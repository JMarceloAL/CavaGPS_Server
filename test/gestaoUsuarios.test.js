// test/gestaoUsuarios.test.js
//
// Tela Usuários (só admin): criar contas com permissões e rastreadores,
// regras do usuário principal, bloquear, senha provisória, excluir — e
// as permissões valendo de verdade em /api e /web/api. Usa users.json e
// user-trackers.json temporários; o trackerStore é trocado por um em
// memória.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-gestao-"));

process.env.USERS_FILE = path.join(pasta, "users.json");
process.env.USER_TRACKERS_FILE = path.join(pasta, "user-trackers.json");
process.env.API_KEY = "chave-de-teste";

const IMEI = "0867689065681597";
const IMEI_OUTRO = "0123456789012345";

const trackerStore = require("../data/trackerStore");

const conhecidos = new Map([
    [IMEI, { imei: IMEI, online: true }],
    [IMEI_OUTRO, { imei: IMEI_OUTRO, online: false }],
]);

trackerStore.getTracker = (imei) => conhecidos.get(imei) || null;
trackerStore.getAllTrackers = () => [...conhecidos.values()];
trackerStore.toPublic = (tracker) => ({ ...tracker });
trackerStore.getSettings = () => ({ speed: { enabled: false, limitKmh: 100 } });

const express = require("express");
const userStore = require("../auth/userStore");
const { router: authRouter } = require("../auth/authRoutes");
const adminRoutes = require("../api/adminRoutes");
const routes = require("../api/routes");
const { router: webRoutes } = require("../api/webRoutes");

const AGENTE = "teste-gestao";
const SENHA_ADMIN = "senhaforte123";

let servidor;
let base;
const tokens = {};

test.before(async () => {
    const app = express();
    app.use(express.json({ limit: "10kb" }));
    app.use("/auth", authRouter);
    app.use("/admin/api", adminRoutes);
    app.use("/web/api", webRoutes);
    app.use("/api", routes);

    await new Promise((resolve) => {
        servidor = app.listen(0, "127.0.0.1", resolve);
    });

    base = `http://127.0.0.1:${servidor.address().port}`;

    await userStore.initialize();
    await userStore.criarPrimeiroAdmin({ usuario: "marcelo", senha: SENHA_ADMIN });

    tokens.marcelo = (await pedir("POST", "/auth/login", { usuario: "marcelo", senha: SENHA_ADMIN })).dados.token;
});

test.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
});

async function pedir(metodo, rota, corpo, quem) {
    const headers = { "Content-Type": "application/json", "User-Agent": AGENTE };

    if (quem) headers.Authorization = `Bearer ${tokens[quem]}`;

    const resposta = await fetch(base + rota, { method: metodo, headers, body: corpo === undefined ? undefined : JSON.stringify(corpo) });

    return { status: resposta.status, dados: await resposta.json() };
}

/** Entra com a senha provisória, troca e guarda o token. */
async function entrar(usuario, provisoria, nova) {
    const primeiro = await pedir("POST", "/auth/login", { usuario, senha: provisoria });

    assert.equal(primeiro.status, 403);
    assert.equal(primeiro.dados.trocarSenha, true);

    const troca = await pedir("POST", "/auth/trocar-senha", { usuario, senhaAtual: provisoria, senhaNova: nova });

    assert.equal(troca.status, 200);
    tokens[usuario] = troca.dados.token;
}

test("gestão: só admin", async () => {
    await userStore.criarUsuario({ usuario: "zeca", senha: "zecasenha123", perfil: "usuario" });
    tokens.zeca = (await pedir("POST", "/auth/login", { usuario: "zeca", senha: "zecasenha123" })).dados.token;

    assert.equal((await pedir("GET", "/admin/api/usuarios", undefined, "zeca")).status, 403);
    assert.equal((await pedir("POST", "/admin/api/usuarios", { usuario: "x" }, "zeca")).status, 403);
});

test("gestão: cria usuário com permissões, rastreadores e senha provisória", async () => {
    const r = await pedir(
        "POST",
        "/admin/api/usuarios",
        {
            usuario: "ana",
            nome: "Ana Paula",
            senha: "provisoria123",
            perfil: "usuario",
            permissoes: { rastreadores: false, comandos: "consultas", alertas: false, historico: false, relatorios: true },
            rastreadores: [{ nome: "Moto", imei: "867689065681597" }, { nome: "ruim", imei: "123" }],
        },
        "marcelo"
    );

    assert.equal(r.status, 201);
    assert.equal(r.dados.usuario.nome, "Ana Paula");
    assert.equal(r.dados.usuario.trocarSenha, true);
    assert.equal(r.dados.usuario.criadoPor, "marcelo");
    assert.deepEqual(r.dados.usuario.permissoes, { rastreadores: false, comandos: "consultas", alertas: false, historico: false, relatorios: true });
    assert.equal(r.dados.usuario.rastreadores.length, 1);
    assert.equal(r.dados.avisos.length, 1);

    // Login repetido e regras de senha/usuário.
    assert.equal((await pedir("POST", "/admin/api/usuarios", { usuario: "ana", senha: "provisoria123", perfil: "usuario" }, "marcelo")).status, 400);
    assert.equal((await pedir("POST", "/admin/api/usuarios", { usuario: "com espaço", senha: "provisoria123", perfil: "usuario" }, "marcelo")).status, 400);
    assert.equal((await pedir("POST", "/admin/api/usuarios", { usuario: "beto", senha: "curta", perfil: "usuario" }, "marcelo")).status, 400);

    // Senha provisória: precisa trocar para entrar.
    await entrar("ana", "provisoria123", "anasenha456");

    const lista = await pedir("GET", "/admin/api/usuarios", undefined, "marcelo");
    const ana = lista.dados.usuarios.find((u) => u.usuario === "ana");

    assert.equal(ana.trocarSenha, false);
    assert.equal(ana.sessoes, 1);
    assert.ok(ana.ultimoAcessoEm);
    assert.ok(!JSON.stringify(lista.dados).includes("hash"));
});

test("permissões: valem em /api e /web/api", async () => {
    // O IMEI que não está na lista continua 404.
    assert.equal((await pedir("GET", `/api/tracker/${IMEI_OUTRO}/settings`, undefined, "ana")).status, 404);

    // Ver alertas pode; mudar não.
    assert.equal((await pedir("GET", `/api/tracker/${IMEI}/settings`, undefined, "ana")).status, 200);
    assert.equal((await pedir("PUT", `/api/tracker/${IMEI}/settings`, { speed: { enabled: true } }, "ana")).status, 403);
    assert.equal((await pedir("POST", `/api/tracker/${IMEI}/geofences`, { name: "x" }, "ana")).status, 403);

    // Histórico não; relatório sim (passa do escopo).
    assert.equal((await pedir("GET", `/api/tracker/${IMEI}/history/days?month=2026-10`, undefined, "ana")).status, 403);
    assert.equal((await pedir("GET", `/api/tracker/${IMEI}/positions?date=2026-10-31`, undefined, "ana")).status, 403);
    assert.notEqual((await pedir("GET", `/api/tracker/${IMEI}/report`, undefined, "ana")).status, 403);

    // Comandos: só consultas.
    const config = await pedir("POST", `/api/tracker/${IMEI}/comandos`, { comando: "RESET", parametros: {} }, "ana");

    assert.equal(config.status, 403);
    assert.match(config.dados.error, /consultas/);

    // Lista de rastreadores: só o admin muda.
    assert.equal((await pedir("POST", "/web/api/rastreadores", { nome: "Carro", imei: "123456789012345" }, "ana")).status, 403);
    assert.equal((await pedir("POST", "/web/api/qr", {}, "ana")).status, 403);
    assert.equal((await pedir("GET", "/web/api/rastreadores", undefined, "ana")).status, 200);

    // O próprio perfil traz as permissões (o painel esconde o que não pode).
    assert.equal((await pedir("GET", "/auth/perfil", undefined, "ana")).dados.permissoes.historico, false);

    // O admin libera o histórico e tira os comandos: vale no próximo pedido.
    const r = await pedir("PUT", "/admin/api/usuarios/ana", { permissoes: { historico: true, comandos: "nenhum" } }, "marcelo");

    assert.equal(r.status, 200);
    assert.equal(r.dados.permissoes.relatorios, true);
    assert.notEqual((await pedir("GET", `/api/tracker/${IMEI}/history/days?month=2026-10`, undefined, "ana")).status, 403);
    assert.equal((await pedir("GET", `/api/tracker/${IMEI}/comandos`, undefined, "ana")).status, 403);
});

test("gestão: rastreadores atribuídos pelo admin", async () => {
    let r = await pedir("POST", "/admin/api/usuarios/ana/rastreadores", { nome: "Carro", imei: "123456789012345" }, "marcelo");

    assert.equal(r.status, 201);
    assert.equal(r.dados.rastreadores.length, 2);

    // Repetido: mensagem fala da lista do usuário.
    r = await pedir("POST", "/admin/api/usuarios/ana/rastreadores", { nome: "Carro 2", imei: "123456789012345" }, "marcelo");
    assert.equal(r.status, 400);
    assert.match(r.dados.error, /deste usuário/);

    // Agora a Ana enxerga o outro IMEI.
    assert.equal((await pedir("GET", `/api/tracker/${IMEI_OUTRO}/settings`, undefined, "ana")).status, 200);

    const carro = (await pedir("GET", "/admin/api/usuarios", undefined, "marcelo")).dados.usuarios.find((u) => u.usuario === "ana").rastreadores.find((t) => t.nome === "Carro");

    r = await pedir("PUT", `/admin/api/usuarios/ana/rastreadores/${carro.id}`, { nome: "Carro da Ana", imei: carro.imei }, "marcelo");
    assert.equal(r.status, 200);

    r = await pedir("DELETE", `/admin/api/usuarios/ana/rastreadores/${carro.id}`, undefined, "marcelo");
    assert.equal(r.dados.rastreadores.length, 1);

    // IMEIs do servidor para escolher, com o nome que as listas dão.
    const disponiveis = await pedir("GET", "/admin/api/usuarios/rastreadores", undefined, "marcelo");

    assert.equal(disponiveis.dados.rastreadores.find((t) => t.imei === IMEI).nome, "Moto");
});

test("gestão: o principal e a própria conta estão protegidos; sempre há um admin", async () => {
    for (const corpo of [{ perfil: "usuario" }, { ativo: false }]) {
        const r = await pedir("PUT", "/admin/api/usuarios/marcelo", corpo, "marcelo");

        assert.equal(r.status, 400, JSON.stringify(corpo));
    }

    assert.equal((await pedir("DELETE", "/admin/api/usuarios/marcelo", undefined, "marcelo")).status, 400);
    assert.equal((await pedir("POST", "/admin/api/usuarios/marcelo/encerrar-sessoes", {}, "marcelo")).status, 400);

    // Segundo admin: ele não se rebaixa nem se exclui.
    await pedir("POST", "/admin/api/usuarios", { usuario: "bia", senha: "biasenha123", perfil: "admin", trocarSenha: false }, "marcelo");
    tokens.bia = (await pedir("POST", "/auth/login", { usuario: "bia", senha: "biasenha123" })).dados.token;

    assert.equal((await pedir("PUT", "/admin/api/usuarios/bia", { perfil: "usuario" }, "bia")).status, 400);
    assert.equal((await pedir("DELETE", "/admin/api/usuarios/bia", undefined, "bia")).status, 400);
});

test("gestão: mudar o perfil derruba as sessões; bloquear impede o login", async () => {
    // A Bia vira usuário: a sessão de admin dela cai.
    let r = await pedir("PUT", "/admin/api/usuarios/bia", { perfil: "usuario", permissoes: { comandos: "nenhum" } }, "marcelo");

    assert.equal(r.status, 200);
    assert.equal(r.dados.sessoes, 0);
    assert.equal((await pedir("GET", "/admin/api/usuarios", undefined, "bia")).status, 401);

    // Bloqueia a Ana: a sessão cai e o login mostra o motivo.
    r = await pedir("PUT", "/admin/api/usuarios/ana", { ativo: false }, "marcelo");
    assert.equal(r.dados.ativo, false);
    assert.equal((await pedir("GET", "/web/api/rastreadores", undefined, "ana")).status, 401);

    const login = await pedir("POST", "/auth/login", { usuario: "ana", senha: "anasenha456" });

    assert.equal(login.status, 403);
    assert.match(login.dados.erro, /bloqueado/);

    // Desbloqueia: entra de novo.
    await pedir("PUT", "/admin/api/usuarios/ana", { ativo: true }, "marcelo");
    assert.equal((await pedir("POST", "/auth/login", { usuario: "ana", senha: "anasenha456" })).status, 200);
});

test("gestão: senha provisória pelo admin e excluir", async () => {
    let r = await pedir("POST", "/admin/api/usuarios/ana/senha", { senha: "outraprov789", exigirTroca: true }, "marcelo");

    assert.equal(r.status, 200);
    assert.equal(r.dados.trocarSenha, true);
    assert.equal((await pedir("POST", "/auth/login", { usuario: "ana", senha: "anasenha456" })).status, 401);

    await entrar("ana", "outraprov789", "anasenha999");

    r = await pedir("DELETE", "/admin/api/usuarios/ana", undefined, "marcelo");
    assert.equal(r.status, 200);

    // Sessão e lista de rastreadores foram junto.
    assert.equal((await pedir("GET", "/web/api/rastreadores", undefined, "ana")).status, 401);
    assert.equal((await pedir("POST", "/auth/login", { usuario: "ana", senha: "anasenha999" })).status, 401);
    assert.ok(!JSON.parse(fs.readFileSync(process.env.USER_TRACKERS_FILE, "utf8")).usuarios.ana);
});
