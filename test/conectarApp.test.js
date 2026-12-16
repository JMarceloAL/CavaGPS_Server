// test/conectarApp.test.js
//
// Tela Servidor > Conectar app: o admin gera um QR com a URL da API e um
// token (/admin/api/conectar-app/qr, pede a senha); o aplicativo troca o
// token pela chave da API e pelos rastreadores escolhidos
// (POST /api/app/pareamento, sem x-api-key, uso único).
//
// Nada aqui toca o disco de verdade: users.json, user-trackers.json e
// conectar-app.json vão para uma pasta temporária.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-conectar-app-"));
const arquivoUrl = path.join(pasta, "conectar-app.json");

process.env.USERS_FILE = path.join(pasta, "users.json");
process.env.USER_TRACKERS_FILE = path.join(pasta, "user-trackers.json");
process.env.CONECTAR_APP_FILE = arquivoUrl;
process.env.API_KEY = "chave-do-app-1234567890";

const IMEI_A = "867689065681597";
const IMEI_B = "123456789012345";

const trackerStore = require("../data/trackerStore");

trackerStore.getTracker = () => null;
trackerStore.getAllTrackers = () => [];
trackerStore.toPublic = (tracker) => ({ ...tracker });

const express = require("express");
const userStore = require("../auth/userStore");
const sessionStore = require("../auth/sessionStore");
const pareamentoStore = require("../auth/pareamentoStore");
const userTrackerStore = require("../data/userTrackerStore");
const conectarAppStore = require("../data/conectarAppStore");
const adminRoutes = require("../api/adminRoutes");
const pareamentoRoutes = require("../api/pareamentoRoutes");
const routes = require("../api/routes");

const AGENTE = "teste-conectar-app";
const SENHA = "senhaforte123";
const URL_APP = "http://192.168.1.17:3000";

let servidor;
let base;
const tokens = {};
const ids = {};

test.before(async () => {
    const app = express();
    app.use(express.json({ limit: "10kb" }));
    app.use("/admin/api", adminRoutes);
    // Mesma ordem do apiServer: o pareamento antes da API com x-api-key.
    app.use("/api/app", pareamentoRoutes);
    app.use("/api", routes);

    await new Promise((resolve) => {
        servidor = app.listen(0, "127.0.0.1", resolve);
    });

    base = `http://127.0.0.1:${servidor.address().port}`;

    await userStore.initialize();
    await userStore.criarPrimeiroAdmin({ usuario: "marcelo", senha: SENHA });

    tokens.admin = sessionStore.criar({ usuario: "marcelo", perfil: "admin", ip: "127.0.0.1", userAgent: AGENTE }).token;
    tokens.usuario = sessionStore.criar({ usuario: "ana", perfil: "usuario", ip: "127.0.0.1", userAgent: AGENTE }).token;

    ids.carro = userTrackerStore.adicionar("marcelo", { nome: "Carro", imei: IMEI_A }).value.id;
    ids.moto = userTrackerStore.adicionar("marcelo", { nome: "Moto", imei: IMEI_B }).value.id;
    ids.daAna = userTrackerStore.adicionar("ana", { nome: "Bike", imei: IMEI_A }).value.id;
});

test.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
});

async function pedir(metodo, rota, corpo, quem = "admin") {
    const headers = { "Content-Type": "application/json", "User-Agent": AGENTE };

    if (quem) headers.Authorization = `Bearer ${tokens[quem]}`;

    const resposta = await fetch(base + rota, {
        method: metodo,
        headers,
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });

    return { status: resposta.status, dados: await resposta.json() };
}

function gerarQr(corpo) {
    return pedir("POST", "/admin/api/conectar-app/qr", { senha: SENHA, url: URL_APP, rastreadores: [], ...corpo });
}

function parear(token) {
    return pedir("POST", "/api/app/pareamento", { token }, null);
}

// ------------------------------------------------------------------
// URL
// ------------------------------------------------------------------

test("padroniza a URL com as mesmas regras do app", () => {
    const casos = [
        ["http://192.168.1.17:3000", "http://192.168.1.17:3000"],
        ["  http://192.168.1.17:3000/  ", "http://192.168.1.17:3000"],
        ["HTTPS://meu.ddns.net/api/", "https://meu.ddns.net"],
        ["meu.ddns.net:9443", "https://meu.ddns.net:9443"],
        ["https://exemplo.com/gps", "https://exemplo.com/gps"],
    ];

    for (const [entrada, esperado] of casos) {
        assert.equal(conectarAppStore.normalizarUrl(entrada), esperado, entrada);
    }

    for (const ruim of ["", "   ", "ftp://x.com", "http://com espaço", "http://x.com/?a=1", "http://x.com/#a", "x".repeat(250), null, 42]) {
        assert.equal(conectarAppStore.normalizarUrl(ruim), null, String(ruim));
    }
});

// ------------------------------------------------------------------
// ABA DO PAINEL (admin)
// ------------------------------------------------------------------

test("só o admin abre a aba Conectar app", async () => {
    const usuario = await pedir("GET", "/admin/api/conectar-app", undefined, "usuario");
    const semLogin = await pedir("GET", "/admin/api/conectar-app", undefined, null);

    assert.equal(usuario.status, 403);
    assert.equal(semLogin.status, 401);
});

test("a aba traz a URL salva (nenhuma ainda), sugestões e a lista do admin", async () => {
    const r = await pedir("GET", "/admin/api/conectar-app");

    assert.equal(r.status, 200);
    assert.equal(r.dados.url, null);
    assert.equal(r.dados.apiKeyDefinida, true);
    assert.ok(Array.isArray(r.dados.sugestoes));
    assert.deepEqual(
        r.dados.rastreadores.map((t) => [t.nome, t.imeiExibicao]),
        [["Carro", IMEI_A], ["Moto", IMEI_B]]
    );
});

test("gerar o QR pede a senha e uma URL válida", async () => {
    const senhaErrada = await gerarQr({ senha: "errada" });
    const urlRuim = await gerarQr({ url: "ftp://servidor" });
    const listaRuim = await gerarQr({ rastreadores: "todos" });

    assert.equal(senhaErrada.status, 401);
    assert.equal(urlRuim.status, 400);
    assert.match(urlRuim.dados.error, /URL inválida/);
    assert.equal(listaRuim.status, 400);
    assert.equal(fs.existsSync(arquivoUrl), false, "nada foi salvo");
});

test("o QR leva a URL e o token, nunca a chave da API", async () => {
    const r = await gerarQr({ url: "http://192.168.1.17:3000/api/", rastreadores: [ids.carro] });

    assert.equal(r.status, 201);
    assert.equal(r.dados.url, URL_APP);
    assert.equal(r.dados.rastreadores, 1);
    assert.ok(!r.dados.qr.includes(process.env.API_KEY));

    const qr = JSON.parse(r.dados.qr);

    assert.deepEqual(Object.keys(qr).sort(), ["app", "token", "url", "v"]);
    assert.equal(qr.app, "cavalleta");
    assert.equal(qr.v, 1);
    assert.equal(qr.url, URL_APP);
    assert.equal(qr.token, r.dados.token);

    // A URL fica salva para a próxima vez.
    assert.equal(JSON.parse(fs.readFileSync(arquivoUrl, "utf8")).url, URL_APP);
    assert.equal((await pedir("GET", "/admin/api/conectar-app")).dados.url, URL_APP);
});

// ------------------------------------------------------------------
// APLICATIVO
// ------------------------------------------------------------------

test("o app troca o token pela chave e pelos rastreadores escolhidos (uma vez só)", async () => {
    const qr = await gerarQr({ rastreadores: [ids.carro, ids.moto] });
    const token = qr.dados.token;

    let estado = await pedir("GET", `/admin/api/conectar-app/qr/estado?t=${token}`);

    assert.equal(estado.dados.valido, true);
    assert.equal(estado.dados.usadoEm, null);

    const r = await parear(token);

    assert.equal(r.status, 200);
    assert.equal(r.dados.url, URL_APP);
    assert.equal(r.dados.apiKey, process.env.API_KEY);
    assert.deepEqual(r.dados.rastreadores, [
        { nome: "Carro", imei: IMEI_A },
        { nome: "Moto", imei: IMEI_B },
    ]);

    estado = await pedir("GET", `/admin/api/conectar-app/qr/estado?t=${token}`);

    assert.ok(estado.dados.usadoEm);

    const deNovo = await parear(token);

    assert.equal(deNovo.status, 410);
    assert.match(deNovo.dados.error, /já foi usado/);
});

test("a chave recebida abre a API; o pareamento não abre o resto da API", async () => {
    const r = await parear((await gerarQr()).dados.token);

    const comChave = await fetch(`${base}/api/trackers`, { headers: { "x-api-key": r.dados.apiKey } });
    const semChave = await fetch(`${base}/api/trackers`);

    assert.equal(comChave.status, 200);
    assert.equal(semChave.status, 401);
});

test("só vão os rastreadores da lista do admin, lidos na hora do pareamento", async () => {
    const qr = await gerarQr({ rastreadores: [ids.carro, ids.daAna, "nao-existe"] });

    assert.equal(qr.dados.rastreadores, 1);

    userTrackerStore.atualizar("marcelo", ids.carro, { nome: "Carro novo", imei: IMEI_A });

    const r = await parear(qr.dados.token);

    assert.deepEqual(r.dados.rastreadores, [{ nome: "Carro novo", imei: IMEI_A }]);
});

test("token inválido, vencido ou de um QR anterior é recusado", async () => {
    const primeiro = await gerarQr();
    const segundo = await gerarQr();

    for (const token of [undefined, "", "curto", "x".repeat(43), primeiro.dados.token]) {
        const r = await parear(token);

        assert.equal(r.status, 410, String(token));
        assert.equal(r.dados.apiKey, undefined);
    }

    // Vencido: adianta o relógio além dos 10 minutos.
    const agora = Date.now;

    Date.now = () => agora() + pareamentoStore.VALIDADE_MS + 1000;

    try {
        assert.equal((await parear(segundo.dados.token)).status, 410);
    } finally {
        Date.now = agora;
    }
});

test("só quem gerou o QR acompanha o estado dele", async () => {
    const qr = await gerarQr();
    const r = await pedir("GET", `/admin/api/conectar-app/qr/estado?t=${qr.dados.token}`, undefined, "usuario");

    assert.equal(r.status, 403);
});
