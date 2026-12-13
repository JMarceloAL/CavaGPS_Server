// test/configServidor.test.js
//
// Tela Servidor > Configuração (/admin/api/config): chave da API, chave
// do MapTiler e portas no .env. Usa .env e users.json temporários
// (ENV_FILE, USERS_FILE) — nunca os de verdade.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-config-"));
const arquivoEnv = path.join(pasta, ".env");

const ENV_INICIAL = [
    "# Servidor do rastreador",
    "TCP_PORT=5000",
    "HTTP_PORT=3000",
    "",
    "# Chave do aplicativo",
    "API_KEY=chave-antiga-1234567890",
    "SESSION_MAX_HOURS=12",
    "TRUST_PROXY=1",
    "",
].join("\n");

fs.writeFileSync(arquivoEnv, ENV_INICIAL);

process.env.ENV_FILE = arquivoEnv;
process.env.USERS_FILE = path.join(pasta, "users.json");
process.env.API_KEY = "chave-antiga-1234567890";
process.env.TCP_PORT = "5000";
process.env.HTTP_PORT = "3000";
delete process.env.MAPTILER_KEY;

const express = require("express");
const userStore = require("../auth/userStore");
const sessionStore = require("../auth/sessionStore");
const adminRoutes = require("../api/adminRoutes");

const AGENTE = "teste-config";
const SENHA = "senhaforte123";

let servidor;
let base;
const tokens = {};

test.before(async () => {
    const app = express();
    app.use(express.json({ limit: "10kb" }));
    app.use("/admin/api", adminRoutes);

    await new Promise((resolve) => {
        servidor = app.listen(0, "127.0.0.1", resolve);
    });

    base = `http://127.0.0.1:${servidor.address().port}`;

    await userStore.initialize();
    await userStore.criarPrimeiroAdmin({ usuario: "marcelo", senha: SENHA });

    tokens.admin = sessionStore.criar({ usuario: "marcelo", perfil: "admin", ip: "127.0.0.1", userAgent: AGENTE }).token;
    tokens.usuario = sessionStore.criar({ usuario: "ana", perfil: "usuario", ip: "127.0.0.1", userAgent: AGENTE }).token;
});

test.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
});

async function pedir(metodo, rota, corpo, quem = "admin") {
    const resposta = await fetch(base + rota, {
        method: metodo,
        headers: { "Content-Type": "application/json", "User-Agent": AGENTE, Authorization: `Bearer ${tokens[quem]}` },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });

    return { status: resposta.status, dados: await resposta.json() };
}

test("config: só o admin", async () => {
    assert.equal((await pedir("GET", "/admin/api/config", undefined, "usuario")).status, 403);
    assert.equal((await pedir("PUT", "/admin/api/config", { senha: SENHA, mapTilerKey: "" }, "usuario")).status, 403);
});

test("config: resumo com a chave mascarada e as portas", async () => {
    const { status, dados } = await pedir("GET", "/admin/api/config");

    assert.equal(status, 200);
    assert.deepEqual(dados.apiKey, { definida: true, final: "…7890" });
    assert.equal(dados.mapTilerKey.definida, false);
    assert.deepEqual(dados.portas, { tcp: { emUso: 5000, salva: 5000 }, http: { emUso: 3000, salva: 3000 } });
    assert.equal(dados.reiniciarParaAplicar, false);
    assert.ok(!JSON.stringify(dados).includes("chave-antiga"));
});

test("config: sem a senha certa não muda nada", async () => {
    const r = await pedir("PUT", "/admin/api/config", { senha: "errada", apiKey: "nova-chave-abcdefghijkl" });

    assert.equal(r.status, 401);
    assert.equal(process.env.API_KEY, "chave-antiga-1234567890");
    assert.equal(fs.readFileSync(arquivoEnv, "utf8"), ENV_INICIAL);

    assert.equal((await pedir("POST", "/admin/api/config/revelar", {})).status, 401);
});

test("config: valida chaves e portas", async () => {
    for (const corpo of [
        { apiKey: "curta" },
        { apiKey: "tem espaço no meio 123456" },
        { mapTilerKey: "x" },
        { tcpPort: 0 },
        { httpPort: 70000 },
        { tcpPort: 3000 },
        {},
    ]) {
        const r = await pedir("PUT", "/admin/api/config", { senha: SENHA, ...corpo });

        assert.equal(r.status, 400, JSON.stringify(corpo));
    }

    assert.equal(fs.readFileSync(arquivoEnv, "utf8"), ENV_INICIAL);
});

test("config: chaves valem na hora; portas ficam para reiniciar; o resto do .env fica igual", async () => {
    let r = await pedir("PUT", "/admin/api/config", { senha: SENHA, apiKey: "nova-chave-abcdefghijkl", mapTilerKey: "Mapa_Chave-123" });

    assert.equal(r.status, 200);
    assert.equal(process.env.API_KEY, "nova-chave-abcdefghijkl");
    assert.equal(process.env.MAPTILER_KEY, "Mapa_Chave-123");
    assert.equal(r.dados.apiKey.final, "…ijkl");

    r = await pedir("PUT", "/admin/api/config", { senha: SENHA, tcpPort: 5023, httpPort: "8080" });

    assert.equal(r.status, 200);
    assert.deepEqual(r.dados.portas, { tcp: { emUso: 5000, salva: 5023 }, http: { emUso: 3000, salva: 8080 } });
    assert.equal(r.dados.reiniciarParaAplicar, true);

    const env = fs.readFileSync(arquivoEnv, "utf8");

    assert.equal(
        env,
        [
            "# Servidor do rastreador",
            "TCP_PORT=5023",
            "HTTP_PORT=8080",
            "",
            "# Chave do aplicativo",
            "API_KEY=nova-chave-abcdefghijkl",
            "SESSION_MAX_HOURS=12",
            "TRUST_PROXY=1",
            "MAPTILER_KEY=Mapa_Chave-123",
            "",
        ].join("\n")
    );

    // Apagar a chave do MapTiler volta para o OpenStreetMap.
    r = await pedir("PUT", "/admin/api/config", { senha: SENHA, mapTilerKey: "" });
    assert.equal(r.dados.mapTilerKey.definida, false);
    assert.match(fs.readFileSync(arquivoEnv, "utf8"), /^MAPTILER_KEY=$/m);
});

test("config: revelar a chave da API com a senha", async () => {
    const r = await pedir("POST", "/admin/api/config/revelar", { senha: SENHA });

    assert.equal(r.status, 200);
    assert.equal(r.dados.apiKey, "nova-chave-abcdefghijkl");
});
