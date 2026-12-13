// test/painelWeb.test.js
//
// Painel web (/web/api): lista de rastreadores por usuário, QR code de
// "adicionar pelo celular" (uso único, sem login) e o escopo por
// usuário em /api (perfil "usuario" só vê os IMEIs da própria lista).
//
// Nada aqui toca o disco de verdade: user-trackers.json vai para uma
// pasta temporária e o trackerStore é trocado por uma versão em memória.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-painel-web-"));
const arquivo = path.join(pasta, "user-trackers.json");

process.env.USER_TRACKERS_FILE = arquivo;
process.env.API_KEY = "chave-de-teste";

// IMEI como o servidor guarda (16 dígitos) e como vem na etiqueta (15).
const IMEI_A = "0867689065681597";
const IMEI_A_ETIQUETA = "867689065681597";
const IMEI_B = "0123456789012345";

// ------------------------------------------------------------------
// trackerStore em memória
// ------------------------------------------------------------------

const trackerStore = require("../data/trackerStore");

const conhecidos = new Map([
    [IMEI_A, { imei: IMEI_A, online: true }],
    [IMEI_B, { imei: IMEI_B, online: false }],
]);

trackerStore.getTracker = (imei) => conhecidos.get(imei) || null;
trackerStore.getAllTrackers = () => [...conhecidos.values()];
trackerStore.toPublic = (tracker) => ({ ...tracker });

const express = require("express");
const sessionStore = require("../auth/sessionStore");
const qrTokenStore = require("../auth/qrTokenStore");
const userTrackerStore = require("../data/userTrackerStore");
const { router: webRoutes, rotasQr } = require("../api/webRoutes");
const routes = require("../api/routes");

const AGENTE = "teste-painel-web";

let servidor;
let base;

const sessoes = {};

test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/web/api", webRoutes);
    app.use("/web/qr", rotasQr);
    app.use("/api", routes);

    await new Promise((resolve) => {
        servidor = app.listen(0, "127.0.0.1", resolve);
    });

    base = `http://127.0.0.1:${servidor.address().port}`;

    for (const [usuario, perfil] of [["ana", "usuario"], ["bruno", "usuario"], ["marcelo", "admin"]]) {
        sessoes[usuario] = sessionStore.criar({ usuario, perfil, ip: "127.0.0.1", userAgent: AGENTE }).token;
    }
});

test.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
});

async function pedir(metodo, rota, { corpo, usuario, chave } = {}) {
    const headers = { "Content-Type": "application/json", "User-Agent": AGENTE };

    if (usuario) headers.Authorization = `Bearer ${sessoes[usuario]}`;
    if (chave) headers["x-api-key"] = chave;

    const resposta = await fetch(base + rota, {
        method: metodo,
        headers,
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });

    return { status: resposta.status, dados: await resposta.json() };
}

// ------------------------------------------------------------------
// LISTA POR USUÁRIO
// ------------------------------------------------------------------

test("sem sessão, /web/api responde 401", async () => {
    const r = await pedir("GET", "/web/api/rastreadores");

    assert.equal(r.status, 401);
});

test("adiciona com o IMEI da etiqueta (15 dígitos) e guarda no formato do servidor", async () => {
    const r = await pedir("POST", "/web/api/rastreadores", {
        usuario: "ana",
        corpo: { nome: "  Moto  ", imei: IMEI_A_ETIQUETA },
    });

    assert.equal(r.status, 201);
    assert.equal(r.dados.nome, "Moto");
    assert.equal(r.dados.imei, IMEI_A);
    assert.equal(r.dados.imeiExibicao, IMEI_A_ETIQUETA);
    assert.equal(r.dados.conhecido, true);

    const salvo = JSON.parse(fs.readFileSync(arquivo, "utf8"));

    assert.equal(salvo.usuarios.ana.length, 1);
    assert.equal(salvo.usuarios.ana[0].imei, IMEI_A);
});

test("recusa nome vazio, IMEI inválido e IMEI repetido", async () => {
    const casos = [
        { nome: "", imei: IMEI_A_ETIQUETA },
        { nome: "x".repeat(26), imei: "111111111111111" },
        { nome: "Carro", imei: "12345" },
        { nome: "Carro", imei: "1867689065681597" },
        { nome: "Carro", imei: IMEI_A },
    ];

    for (const corpo of casos) {
        const r = await pedir("POST", "/web/api/rastreadores", { usuario: "ana", corpo });

        assert.equal(r.status, 400, JSON.stringify(corpo));
        assert.ok(r.dados.error);
    }

    assert.equal(userTrackerStore.listar("ana").length, 1);
});

test("IMEI que nunca falou com o servidor é salvo com conhecido=false", async () => {
    const r = await pedir("POST", "/web/api/rastreadores", {
        usuario: "ana",
        corpo: { nome: "Novo", imei: "999999999999999" },
    });

    assert.equal(r.status, 201);
    assert.equal(r.dados.conhecido, false);
});

test("cada usuário vê só a própria lista; editar e remover de outro dá 404", async () => {
    const daAna = (await pedir("GET", "/web/api/rastreadores", { usuario: "ana" })).dados.rastreadores;
    const doBruno = (await pedir("GET", "/web/api/rastreadores", { usuario: "bruno" })).dados.rastreadores;

    assert.equal(daAna.length, 2);
    assert.equal(doBruno.length, 0);

    const id = daAna[1].id;

    assert.equal((await pedir("PUT", `/web/api/rastreadores/${id}`, { usuario: "bruno", corpo: { nome: "X", imei: IMEI_B } })).status, 404);
    assert.equal((await pedir("DELETE", `/web/api/rastreadores/${id}`, { usuario: "bruno" })).status, 404);

    const editado = await pedir("PUT", `/web/api/rastreadores/${id}`, { usuario: "ana", corpo: { nome: "Caminhão", imei: IMEI_B } });

    assert.equal(editado.status, 200);
    assert.equal(editado.dados.nome, "Caminhão");
    assert.equal(editado.dados.imei, IMEI_B);

    assert.equal((await pedir("DELETE", `/web/api/rastreadores/${id}`, { usuario: "ana" })).status, 200);
    assert.equal(userTrackerStore.listar("ana").length, 1);
});

// ------------------------------------------------------------------
// ESCOPO EM /api
// ------------------------------------------------------------------

test("perfil usuario: /api só mostra e só abre os IMEIs da própria lista", async () => {
    const lista = await pedir("GET", "/api/trackers", { usuario: "ana" });

    assert.equal(lista.status, 200);
    assert.deepEqual(lista.dados.map((t) => t.imei), [IMEI_A]);

    assert.equal((await pedir("GET", `/api/tracker/${IMEI_A}`, { usuario: "ana" })).status, 200);
    assert.equal((await pedir("GET", `/api/tracker/${IMEI_B}`, { usuario: "ana" })).status, 404);
    assert.equal((await pedir("GET", `/api/location/${IMEI_B}`, { usuario: "ana" })).status, 404);
    assert.equal((await pedir("GET", `/api/tracker/${IMEI_B}/events`, { usuario: "ana" })).status, 404);

    const doBruno = await pedir("GET", "/api/trackers", { usuario: "bruno" });

    assert.deepEqual(doBruno.dados, []);
});

test("admin e aplicativo (x-api-key) continuam vendo todos", async () => {
    const admin = await pedir("GET", "/api/trackers", { usuario: "marcelo" });
    const app = await pedir("GET", "/api/trackers", { chave: "chave-de-teste" });

    assert.equal(admin.dados.length, 2);
    assert.equal(app.dados.length, 2);
    assert.equal((await pedir("GET", `/api/tracker/${IMEI_B}`, { usuario: "marcelo" })).status, 200);
});

// ------------------------------------------------------------------
// QR CODE
// ------------------------------------------------------------------

test("QR: gera endereço /adicionar com token e o celular cadastra sem login, uma vez só", async () => {
    const qr = await pedir("POST", "/web/api/qr", { usuario: "bruno" });

    assert.equal(qr.status, 201);
    assert.ok(qr.dados.token.length >= 40);
    // Aberto por 127.0.0.1: só entram os IPs da rede local da máquina
    // (pode não haver nenhum numa máquina sem rede).
    assert.ok(Array.isArray(qr.dados.enderecos));

    for (const endereco of qr.dados.enderecos) {
        assert.match(endereco, /^http:\/\/.+\/adicionar\?t=/);
        assert.doesNotMatch(endereco, /localhost|127\.0\.0\.1/);
    }

    const t = qr.dados.token;

    assert.deepEqual((await pedir("GET", `/web/api/qr/estado?t=${t}`, { usuario: "bruno" })).dados.adicionado, null);

    // O celular abre a página: sem Authorization.
    const aberto = await pedir("GET", `/web/qr/${t}`);

    assert.equal(aberto.status, 200);
    assert.equal(aberto.dados.valido, true);

    // IMEI errado não gasta o token.
    const errado = await pedir("POST", `/web/qr/${t}`, { corpo: { nome: "Carro", imei: "123" } });

    assert.equal(errado.status, 400);

    const certo = await pedir("POST", `/web/qr/${t}`, { corpo: { nome: "Carro", imei: "123456789012345" } });

    assert.equal(certo.status, 201);
    assert.equal(certo.dados.nome, "Carro");
    assert.equal(certo.dados.imeiExibicao, "123456789012345");
    assert.equal(certo.dados.conhecido, true);

    // Foi para a lista de quem gerou o QR.
    assert.deepEqual(userTrackerStore.listar("bruno").map((r) => r.imei), [IMEI_B]);

    // O painel fica sabendo; outro usuário não.
    const estado = await pedir("GET", `/web/api/qr/estado?t=${t}`, { usuario: "bruno" });

    assert.equal(estado.dados.adicionado.nome, "Carro");
    assert.equal((await pedir("GET", `/web/api/qr/estado?t=${t}`, { usuario: "ana" })).dados.valido, false);

    // Segunda vez: 410.
    assert.equal((await pedir("GET", `/web/qr/${t}`)).status, 410);
    assert.equal((await pedir("POST", `/web/qr/${t}`, { corpo: { nome: "Outro", imei: "111111111111111" } })).status, 410);
});

test("QR: gerar outro anula o anterior; token inventado ou vencido dá 410", async () => {
    const primeiro = (await pedir("POST", "/web/api/qr", { usuario: "ana" })).dados.token;
    const segundo = (await pedir("POST", "/web/api/qr", { usuario: "ana" })).dados.token;

    assert.equal((await pedir("GET", `/web/qr/${primeiro}`)).status, 410);
    assert.equal((await pedir("GET", `/web/qr/${segundo}`)).status, 200);
    assert.equal((await pedir("GET", `/web/qr/${"x".repeat(43)}`)).status, 410);

    const agora = Date.now;

    try {
        Date.now = () => agora() + qrTokenStore.VALIDADE_MS + 1000;

        assert.equal((await pedir("GET", `/web/qr/${segundo}`)).status, 410);
    } finally {
        Date.now = agora;
    }
});

test("enderecosParaCelular: usa o Host quando não é localhost e sempre põe a porta", () => {
    const { enderecosParaCelular } = require("../api/webRoutes");

    const pedido = (host) => ({ protocol: "http", headers: { host }, socket: { localPort: 3000 } });

    assert.equal(enderecosParaCelular(pedido("192.168.0.15:3000"))[0], "http://192.168.0.15:3000");

    for (const endereco of enderecosParaCelular(pedido("localhost:3000"))) {
        assert.doesNotMatch(endereco, /localhost/);
        assert.match(endereco, /:3000$/);
    }
});

// ------------------------------------------------------------------
// WEBSOCKET
// ------------------------------------------------------------------

test("WebSocket: perfil usuario só recebe os IMEIs da lista e não vê o terminal; admin recebe tudo", async () => {
    const http = require("http");
    const WebSocket = require("ws");
    const createWsServer = require("../realtime/wsServer");

    const servidorWs = http.createServer();
    const realtime = createWsServer(servidorWs);

    await new Promise((resolve) => servidorWs.listen(0, "127.0.0.1", resolve));

    const porta = servidorWs.address().port;

    async function conectar(usuario) {
        const ws = new WebSocket(`ws://127.0.0.1:${porta}/ws?token=${sessoes[usuario]}`, {
            headers: { "User-Agent": AGENTE },
        });

        const recebidas = [];

        ws.on("message", (dados) => recebidas.push(JSON.parse(dados)));
        await new Promise((resolve, reject) => {
            ws.once("open", resolve);
            ws.once("error", reject);
        });

        return { ws, recebidas };
    }

    try {
        // ana tem só o IMEI_A (testes acima).
        const ana = await conectar("ana");
        const admin = await conectar("marcelo");

        realtime.broadcastLocation(IMEI_A, { latitude: -15.8, longitude: -47.9 });
        realtime.broadcastLocation(IMEI_B, { latitude: -15.7, longitude: -47.8 });
        realtime.broadcastTerminal("linha do terminal");

        await new Promise((resolve) => setTimeout(resolve, 200));

        const tipos = (lista) => lista.filter((m) => m.tipo !== "CONECTADO").map((m) => `${m.tipo}:${m.imei || ""}`);

        assert.deepEqual(tipos(ana.recebidas), [`LOCATION:${IMEI_A}`]);
        assert.deepEqual(tipos(admin.recebidas), [`LOCATION:${IMEI_A}`, `LOCATION:${IMEI_B}`, "TERMINAL:"]);

        ana.ws.close();
        admin.ws.close();
    } finally {
        servidorWs.closeAllConnections?.();
        servidorWs.close();
    }
});
