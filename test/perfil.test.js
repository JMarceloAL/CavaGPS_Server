// test/perfil.test.js
//
// Perfil do usuário no painel (tela Perfil): nome de exibição e foto em
// /auth/perfil. O usuário de login não muda. Usa um users.json
// temporário (USERS_FILE) — nunca o data/users.json de verdade.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-perfil-"));
const arquivo = path.join(pasta, "users.json");

process.env.USERS_FILE = arquivo;

const express = require("express");
const userStore = require("../auth/userStore");
const sessionStore = require("../auth/sessionStore");
const { router: authRouter } = require("../auth/authRoutes");

const AGENTE = "teste-perfil";

// Menor JPEG/PNG que passam na conferência do começo do arquivo.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 2)]);

let servidor;
let base;
let token;

test.before(async () => {
    const app = express();
    // Igual ao servidor de verdade (api/apiServer.js).
    app.use(express.json({ limit: "10kb" }));
    app.use("/auth", authRouter);

    await new Promise((resolve) => {
        servidor = app.listen(0, "127.0.0.1", resolve);
    });

    base = `http://127.0.0.1:${servidor.address().port}`;

    await userStore.initialize();
    await userStore.criarPrimeiroAdmin({ usuario: "marcelo", senha: "senhaforte123" });

    token = sessionStore.criar({ usuario: "marcelo", perfil: "admin", ip: "127.0.0.1", userAgent: AGENTE }).token;
});

test.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
});

async function pedir(metodo, rota, { json, corpo, tipo, semToken } = {}) {
    const headers = { "User-Agent": AGENTE };

    if (!semToken) headers.Authorization = `Bearer ${token}`;
    if (json !== undefined) headers["Content-Type"] = "application/json";
    if (tipo) headers["Content-Type"] = tipo;

    const resposta = await fetch(base + rota, {
        method: metodo,
        headers,
        body: json !== undefined ? JSON.stringify(json) : corpo,
    });

    return { status: resposta.status, dados: await resposta.json() };
}

test("perfil: sem sessão responde 401", async () => {
    assert.equal((await pedir("GET", "/auth/perfil", { semToken: true })).status, 401);
    assert.equal((await pedir("PUT", "/auth/perfil", { json: { nome: "X" }, semToken: true })).status, 401);
    assert.equal((await pedir("PUT", "/auth/perfil/foto", { corpo: JPEG, tipo: "image/jpeg", semToken: true })).status, 401);
});

test("perfil: começa sem nome e sem foto", async () => {
    const { status, dados } = await pedir("GET", "/auth/perfil");

    assert.equal(status, 200);
    assert.deepEqual(dados, {
        usuario: "marcelo",
        perfil: "admin",
        nome: "",
        foto: null,
        // Admin pode tudo (tela Usuários).
        permissoes: { rastreadores: true, comandos: "completo", alertas: true, historico: true, relatorios: true },
    });
});

test("perfil: nome de exibição (limpa espaços, limite, apagar) sem mudar o login", async () => {
    let r = await pedir("PUT", "/auth/perfil", { json: { nome: "  João   Marcelo  " } });

    assert.equal(r.status, 200);
    assert.equal(r.dados.nome, "João Marcelo");
    assert.equal(r.dados.usuario, "marcelo");

    r = await pedir("PUT", "/auth/perfil", { json: { nome: "x".repeat(userStore.NOME_MAX + 1) } });
    assert.equal(r.status, 400);

    r = await pedir("PUT", "/auth/perfil", { json: { nome: "<script>" } });
    assert.equal(r.status, 400);

    // Gravado no disco, e o login continua igual.
    const salvo = JSON.parse(fs.readFileSync(arquivo, "utf8"))[0];

    assert.equal(salvo.nome, "João Marcelo");
    assert.equal(salvo.usuario, "marcelo");
    assert.ok(await userStore.verificar("marcelo", "senhaforte123"));

    r = await pedir("PUT", "/auth/perfil", { json: { nome: "" } });
    assert.equal(r.dados.nome, "");
});

test("perfil: foto JPEG/PNG vira data URL; tipo falso, grande demais e apagar", async () => {
    let r = await pedir("PUT", "/auth/perfil/foto", { corpo: JPEG, tipo: "image/jpeg" });

    assert.equal(r.status, 200);
    assert.equal(r.dados.foto, `data:image/jpeg;base64,${JPEG.toString("base64")}`);

    r = await pedir("PUT", "/auth/perfil/foto", { corpo: PNG, tipo: "image/png" });
    assert.equal(r.status, 200);
    assert.match(r.dados.foto, /^data:image\/png;base64,/);

    // Diz que é JPEG, mas o conteúdo não é.
    r = await pedir("PUT", "/auth/perfil/foto", { corpo: Buffer.from("<svg onload=alert(1)>"), tipo: "image/jpeg" });
    assert.equal(r.status, 400);

    // Tipo fora da lista (o express.raw nem lê o corpo).
    r = await pedir("PUT", "/auth/perfil/foto", { corpo: JPEG, tipo: "image/svg+xml" });
    assert.equal(r.status, 400);

    r = await pedir("PUT", "/auth/perfil/foto", {
        corpo: Buffer.concat([JPEG, Buffer.alloc(userStore.FOTO_MAX_BYTES)]),
        tipo: "image/jpeg",
    });
    assert.equal(r.status, 413);

    // As recusas não apagaram a foto que já estava.
    assert.match((await pedir("GET", "/auth/perfil")).dados.foto, /^data:image\/png;base64,/);

    r = await pedir("DELETE", "/auth/perfil/foto");
    assert.equal(r.status, 200);
    assert.equal(r.dados.foto, null);
});
