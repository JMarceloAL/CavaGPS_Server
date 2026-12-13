// test/comandosApi.test.js
//
// Comandos pelo aplicativo (/api/.../comandos): consulta só com a
// x-api-key, configuração e controle só com login do servidor, e o
// aviso COMMAND pelo WebSocket a cada mudança de status.
//
// Nada aqui toca o disco de verdade: users.json vai para uma pasta
// temporária e o trackerStore é trocado por uma versão em memória
// (o data/store.json real pode estar em uso pelo servidor).

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-comandos-"));
const arquivoUsuarios = path.join(pasta, "users.json");

process.env.USERS_FILE = arquivoUsuarios;
process.env.API_KEY = "chave-de-teste";

const IMEI = "123456789012345";

// ------------------------------------------------------------------
// trackerStore em memória
// ------------------------------------------------------------------

const trackerStore = require("../data/trackerStore");

const listas = new Map([[IMEI, []]]);

trackerStore.getTracker = (imei) => (listas.has(imei) ? { imei, online: false } : null);
trackerStore.getCommandList = (imei) => listas.get(imei) || null;
trackerStore.saveNow = () => {};
trackerStore.saveSoon = () => {};
trackerStore.updateDeviceConfig = () => ({ previous: {}, current: {} });
trackerStore.updateDeviceStatus = () => {};

const alertEngine = require("../alerts/alertEngine");
alertEngine.emit = () => {};
alertEngine.handleDeviceConfig = () => {};

const express = require("express");
const userStore = require("../auth/userStore");
const commandService = require("../tcp/commandService");
const commandSessionStore = require("../auth/commandSessionStore");
const routes = require("../api/routes");

const avisos = [];

commandService.attachRealtime({
    broadcastCommand: (imei, comando) => avisos.push({ imei, status: comando.status, id: comando.id }),
    broadcastTerminal: () => {},
});

let servidor;
let base;

test.before(async () => {
    await userStore.initialize();
    await userStore.criarPrimeiroAdmin({ usuario: "marcelo", senha: "senhaforte123" });

    const app = express();
    app.use(express.json());
    app.use("/api", routes);

    await new Promise((resolve) => {
        servidor = app.listen(0, "127.0.0.1", resolve);
    });

    base = `http://127.0.0.1:${servidor.address().port}`;
});

test.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
});

async function pedir(metodo, rota, { corpo, token, semChave } = {}) {
    const headers = { "Content-Type": "application/json" };

    if (!semChave) headers["x-api-key"] = "chave-de-teste";
    if (token) headers["x-comando-token"] = token;

    const resposta = await fetch(base + rota, {
        method: metodo,
        headers,
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });

    return { status: resposta.status, dados: await resposta.json() };
}

async function entrar(usuario = "marcelo", senha = "senhaforte123") {
    return pedir("POST", "/api/comandos/sessao", { corpo: { usuario, senha } });
}

function ultimoComando() {
    const lista = listas.get(IMEI);
    return lista[lista.length - 1];
}

// ------------------------------------------------------------------

test("sem x-api-key nada passa", async () => {
    assert.equal((await pedir("GET", "/api/comandos", { semChave: true })).status, 401);
    assert.equal(
        (await pedir("POST", `/api/tracker/${IMEI}/comandos`, { corpo: { comando: "STATUS" }, semChave: true })).status,
        401
    );
});

test("catálogo vem com os grupos e sem os comandos proibidos", async () => {
    const { status, dados } = await pedir("GET", "/api/comandos");

    assert.equal(status, 200);
    assert.deepEqual([...new Set(dados.map((item) => item.grupo))].sort(), ["configuracao", "consulta", "controle"]);
    assert.ok(!dados.some((item) => ["FORMAT", "SERVER_DEFINIR", "APN_DEFINIR"].includes(item.id)));
    assert.ok(dados.every((item) => Array.isArray(item.parametros)));
});

test("consulta: basta a x-api-key", async () => {
    const r = await pedir("POST", `/api/tracker/${IMEI}/comandos`, { corpo: { comando: "STATUS" } });

    assert.equal(r.status, 201);
    assert.equal(r.dados.status, "PENDENTE");
    assert.equal(r.dados.texto, "STATUS#");
    assert.equal(r.dados.origem, "app");
    assert.equal(r.dados.solicitante, "app");
});

test("configuração e controle: recusados sem login", async () => {
    const antes = listas.get(IMEI).length;

    for (const corpo of [
        { comando: "TIMER_DEFINIR", parametros: { accOn: 10, accOff: 30 } },
        { comando: "RELAY_CORTAR" },
        { comando: "RELAY_RESTAURAR" },
        { comando: "RESET" },
    ]) {
        const r = await pedir("POST", `/api/tracker/${IMEI}/comandos`, { corpo });

        assert.equal(r.status, 401, corpo.comando);
        assert.equal(r.dados.exigeLogin, true);
    }

    const falso = await pedir("POST", `/api/tracker/${IMEI}/comandos`, {
        corpo: { comando: "RESET" },
        token: "f".repeat(64),
    });

    assert.equal(falso.status, 401);
    assert.equal(listas.get(IMEI).length, antes, "comando protegido entrou na fila");
});

test("login: senha errada é recusada, certa devolve token que libera os protegidos", async () => {
    const errada = await entrar("marcelo", "errada123");

    assert.equal(errada.status, 401);
    assert.equal(errada.dados.token, undefined);

    const certa = await entrar();

    assert.equal(certa.status, 200);
    assert.match(certa.dados.token, /^[0-9a-f]{64}$/);
    assert.ok(Date.parse(certa.dados.expiraEm) > Date.now());

    const r = await pedir("POST", `/api/tracker/${IMEI}/comandos`, {
        corpo: { comando: "TIMER_DEFINIR", parametros: { accOn: 10, accOff: 30 } },
        token: certa.dados.token,
    });

    assert.equal(r.status, 201);
    assert.equal(r.dados.texto, "TIMER,10,30#");
    assert.equal(r.dados.solicitante, "marcelo");
});

test("parâmetro fora da faixa continua recusado mesmo com login", async () => {
    const { dados } = await entrar();

    const r = await pedir("POST", `/api/tracker/${IMEI}/comandos`, {
        corpo: { comando: "TIMER_DEFINIR", parametros: { accOn: 1, accOff: 30 } },
        token: dados.token,
    });

    assert.equal(r.status, 400);
});

test("encerrar a sessão invalida o token", async () => {
    const { dados } = await entrar();

    await pedir("DELETE", "/api/comandos/sessao", { token: dados.token });

    const r = await pedir("POST", `/api/tracker/${IMEI}/comandos`, {
        corpo: { comando: "RESET" },
        token: dados.token,
    });

    assert.equal(r.status, 401);
});

test("trocar a senha derruba os tokens de comando do usuário", () => {
    const sessao = commandSessionStore.criar({ usuario: "Marcelo", perfil: "admin" });

    assert.ok(commandSessionStore.validar(sessao.token));
    assert.equal(commandSessionStore.destruirPorUsuario("marcelo") >= 1, true);
    assert.equal(commandSessionStore.validar(sessao.token), null);
});

test("histórico, consulta de um comando e cancelamento", async () => {
    const lista = await pedir("GET", `/api/tracker/${IMEI}/comandos?limite=2`);

    assert.equal(lista.status, 200);
    assert.equal(lista.dados.comandos.length, 2);
    assert.equal(lista.dados.comandos[0].comando, "TIMER_DEFINIR", "mais recente primeiro");

    const id = lista.dados.comandos[0].id;

    assert.equal((await pedir("GET", `/api/tracker/${IMEI}/comandos/${id}`)).dados.id, id);
    assert.equal((await pedir("GET", `/api/tracker/${IMEI}/comandos/nao-existe`)).status, 404);
    assert.equal((await pedir("GET", "/api/tracker/999/comandos")).status, 404);

    const cancelado = await pedir("DELETE", `/api/tracker/${IMEI}/comandos/${id}`);

    assert.equal(cancelado.status, 200);
    assert.equal(cancelado.dados.status, "CANCELADO");
});

test("WebSocket recebe COMMAND a cada mudança de status, com a resposta", () => {
    avisos.length = 0;

    const r = commandService.enfileirar(IMEI, "TIMER", {}, { origem: "app", solicitante: "app" });

    assert.deepEqual(avisos.at(-1), { imei: IMEI, status: "PENDENTE", id: r.value.id });

    // Simula o envio pela conexão TCP e a resposta do J16.
    const comando = ultimoComando();
    comando.status = "ENVIADO";
    comando.flag = 7;

    commandService.receberResposta(IMEI, { resposta: "Timer:5,5;", flagServidor: 7 });

    assert.deepEqual(avisos.at(-1), { imei: IMEI, status: "RESPONDIDO", id: r.value.id });
    assert.equal(comando.resposta, "Timer:5,5;");
});

test("conta antiga com admin/admin não abre sessão de comandos", async () => {
    const sal = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync("admin", sal, 64).toString("hex");

    fs.writeFileSync(arquivoUsuarios, JSON.stringify([{ usuario: "admin", perfil: "admin", sal, hash }]));
    await userStore.initialize();

    const r = await entrar("admin", "admin");

    assert.equal(r.status, 403);
    assert.equal(r.dados.trocarSenha, true);
    assert.equal(r.dados.token, undefined);
});
