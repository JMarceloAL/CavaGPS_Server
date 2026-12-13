// test/usuarios.test.js
//
// Primeira execução (criar o administrador), login, troca de senha e
// conta antiga com admin/admin. Usa um users.json temporário
// (USERS_FILE) — nunca o data/users.json de verdade.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-usuarios-"));
const arquivo = path.join(pasta, "users.json");

process.env.USERS_FILE = arquivo;

const express = require("express");
const userStore = require("../auth/userStore");
const { router: authRouter } = require("../auth/authRoutes");

let servidor;
let base;

test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/auth", authRouter);

    await new Promise((resolve) => {
        servidor = app.listen(0, "127.0.0.1", resolve);
    });

    base = `http://127.0.0.1:${servidor.address().port}`;

    await userStore.initialize();
});

test.after(() => {
    // Fecha também as conexões keep-alive do fetch, para o servidor de
    // teste parar na hora.
    servidor.closeAllConnections();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
});

async function post(rota, corpo) {
    const resposta = await fetch(base + rota, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(corpo),
    });

    return { status: resposta.status, dados: await resposta.json(), cookie: resposta.headers.get("set-cookie") };
}

async function estado() {
    return (await fetch(base + "/auth/estado")).json();
}

/** Grava um users.json com o admin/admin das versões antigas. */
function gravarLegado() {
    const sal = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync("admin", sal, 64).toString("hex");

    fs.writeFileSync(
        arquivo,
        JSON.stringify([{ usuario: "admin", perfil: "admin", sal, hash, criadoEm: new Date().toISOString() }])
    );
}

test("sem usuário cadastrado: servidor pede para configurar e não cria admin/admin", async () => {
    assert.equal(userStore.precisaConfigurar(), true);
    assert.equal(fs.existsSync(arquivo), false);
    assert.deepEqual(await estado(), { configurado: false });

    const login = await post("/auth/login", { usuario: "admin", senha: "admin" });

    assert.equal(login.status, 409);
    assert.equal(login.dados.configurar, true);
    assert.equal(login.dados.token, undefined);
});

test("primeiro usuário: recusa usuário e senha fora das regras", async () => {
    const casos = [
        { usuario: "marcelo", senha: "1234567" },
        { usuario: "operador1", senha: "operador1" },
        { usuario: "operador1", senha: "OPERADOR1" },
        { usuario: "com espaço", senha: "senhaforte123" },
        { usuario: "", senha: "senhaforte123" },
    ];

    for (const corpo of casos) {
        const r = await post("/auth/configurar", corpo);

        assert.equal(r.status, 400, JSON.stringify(corpo));
        assert.ok(r.dados.erro);
    }

    assert.equal(userStore.precisaConfigurar(), true);
});

test("primeiro usuário: cria o administrador, já entra e não deixa criar outro", async () => {
    const r = await post("/auth/configurar", { usuario: "marcelo", senha: "senhaforte123" });

    assert.equal(r.status, 200);
    assert.equal(r.dados.usuario, "marcelo");
    assert.equal(r.dados.perfil, "admin");
    assert.ok(r.dados.token);
    assert.match(r.cookie, /cc_gate=/);

    assert.deepEqual(await estado(), { configurado: true });

    const salvo = JSON.parse(fs.readFileSync(arquivo, "utf8"));

    assert.equal(salvo.length, 1);
    assert.equal(salvo[0].perfil, "admin");
    assert.ok(!JSON.stringify(salvo).includes("senhaforte123"), "senha em texto puro no arquivo");

    const outro = await post("/auth/configurar", { usuario: "intruso", senha: "outrasenha123" });

    assert.equal(outro.status, 409);
    assert.equal(JSON.parse(fs.readFileSync(arquivo, "utf8")).length, 1);
});

test("login com o usuário criado", async () => {
    assert.equal((await post("/auth/login", { usuario: "marcelo", senha: "errada123" })).status, 401);

    const certo = await post("/auth/login", { usuario: "Marcelo", senha: "senhaforte123" });

    assert.equal(certo.status, 200);
    assert.ok(certo.dados.token);
});

test("trocar senha: regra da senha nova não revela se a atual está certa", async () => {
    const fracaComAtualErrada = await post("/auth/trocar-senha", {
        usuario: "marcelo",
        senhaAtual: "errada123",
        senhaNova: "curta",
    });

    const fracaComAtualCerta = await post("/auth/trocar-senha", {
        usuario: "marcelo",
        senhaAtual: "senhaforte123",
        senhaNova: "curta",
    });

    assert.equal(fracaComAtualErrada.status, 400);
    assert.equal(fracaComAtualCerta.status, 400);
    assert.equal(fracaComAtualErrada.dados.erro, fracaComAtualCerta.dados.erro);
});

test("trocar senha: exige a senha atual e passa a valer só a nova", async () => {
    const errada = await post("/auth/trocar-senha", {
        usuario: "marcelo",
        senhaAtual: "errada123",
        senhaNova: "novasenha456",
    });

    assert.equal(errada.status, 401);

    const certa = await post("/auth/trocar-senha", {
        usuario: "marcelo",
        senhaAtual: "senhaforte123",
        senhaNova: "novasenha456",
    });

    assert.equal(certa.status, 200);
    assert.ok(certa.dados.token);

    assert.equal((await post("/auth/login", { usuario: "marcelo", senha: "senhaforte123" })).status, 401);
    assert.equal((await post("/auth/login", { usuario: "marcelo", senha: "novasenha456" })).status, 200);
});

test("dois pedidos ao mesmo tempo criam um único administrador", async () => {
    fs.writeFileSync(arquivo, "[]");
    await userStore.initialize();

    assert.equal(userStore.precisaConfigurar(), true);

    const resultados = await Promise.allSettled([
        userStore.criarPrimeiroAdmin({ usuario: "primeiro", senha: "senhaforte123" }),
        userStore.criarPrimeiroAdmin({ usuario: "segundo", senha: "senhaforte123" }),
    ]);

    assert.equal(resultados.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(JSON.parse(fs.readFileSync(arquivo, "utf8")).length, 1);
});

test("conta antiga com admin/admin: login só depois de trocar a senha", async () => {
    gravarLegado();
    await userStore.initialize();

    assert.equal((await userStore.verificar("admin", "admin")).trocarSenha, true);

    const login = await post("/auth/login", { usuario: "admin", senha: "admin" });

    assert.equal(login.status, 403);
    assert.equal(login.dados.trocarSenha, true);
    assert.equal(login.dados.token, undefined);

    const troca = await post("/auth/trocar-senha", {
        usuario: "admin",
        senhaAtual: "admin",
        senhaNova: "senhanova789",
    });

    assert.equal(troca.status, 200);
    assert.ok(troca.dados.token);
    assert.equal(troca.dados.perfil, "admin");

    assert.equal((await userStore.verificar("admin", "senhanova789")).trocarSenha, false);
    assert.equal(await userStore.verificar("admin", "admin"), null);
    assert.ok(!fs.readFileSync(arquivo, "utf8").includes("trocarSenha"));
});
