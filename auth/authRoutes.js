// auth/authRoutes.js
//
// Rotas públicas de autenticação.
//
//   POST /auth/login   -> valida usuário/senha e abre a sessão
//   POST /auth/logout  -> encerra a sessão
//   GET  /auth/me      -> confirma que o token ainda vale
//   POST /auth/ping    -> renova o tempo de inatividade
//
// Usuários e senhas ficam em auth/userStore.js (data/users.json). A
// API_KEY do .env NÃO é mais usada como senha — ela serve só para o
// aplicativo chamar a API.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");

const sessionStore = require("./sessionStore");
const limiter = require("./loginLimiter");
const userStore = require("./userStore");

const {
    lerCookies,
    definirCookieGate,
    limparCookieGate,
    contextoDoPedido,
    cspLogin,
    semCache,
    COOKIE_GATE,
} = require("./security");

const router = express.Router();

const LIMITE_USUARIO = 64;
const LIMITE_SENHA = 512;

function textoValido(valor, limite) {
    return (
        typeof valor === "string" &&
        valor.length > 0 &&
        valor.length <= limite
    );
}

// ------------------------------------------------------------------
// PÁGINA DE LOGIN (com nonce CSP gerado a cada carregamento)
// ------------------------------------------------------------------

const CAMINHO_LOGIN = path.join(
    __dirname,
    "..",
    "public",
    "login.html"
);

function servirLogin(req, res) {
    let html;

    try {
        html = fs.readFileSync(CAMINHO_LOGIN, "utf8");
    } catch (error) {
        console.error(
            "[auth] Não consegui ler public/login.html:",
            error.message
        );

        return res
            .status(500)
            .type("text/plain")
            .send("Página de login indisponível.");
    }

    const nonce = crypto.randomBytes(16).toString("base64");

    semCache(res);

    res.setHeader("Content-Security-Policy", cspLogin(nonce));
    res.type("html");

    res.send(html.split("__CSP_NONCE__").join(nonce));
}

// ------------------------------------------------------------------
// LOGIN
// ------------------------------------------------------------------

router.post("/login", async (req, res) => {
    const contexto = contextoDoPedido(req);
    const ip = contexto.ip;

    semCache(res);

    const bloqueio = limiter.checar(ip);

    if (!bloqueio.permitido) {
        await limiter.atraso();

        return res.status(429).json({
            erro: "Muitas tentativas. Tente novamente mais tarde.",
            esperarSegundos: bloqueio.esperarSegundos,
        });
    }

    const corpo = req.body || {};

    const usuarioOk = textoValido(corpo.usuario, LIMITE_USUARIO);
    const senhaOk = textoValido(corpo.senha, LIMITE_SENHA);

    // Mesmo com o corpo inválido, seguimos pelo caminho normal (atraso
    // + mensagem genérica) para não entregar pistas.
    const usuario = usuarioOk ? corpo.usuario.trim() : "";
    const senha = senhaOk ? corpo.senha : "";

    // verificar() roda o scrypt mesmo quando o usuário não existe, para
    // o tempo de resposta não revelar quais usuários estão cadastrados.
    const conta = await userStore.verificar(usuario, senha);
    const autorizado = usuarioOk && senhaOk && conta !== null;

    await limiter.atraso();

    if (!autorizado) {
        const falha = limiter.registrarFalha(ip);

        console.warn(
            `[auth] Login recusado (ip=${ip}, tentativas restantes=${falha.restantes})`
        );

        // Mensagem idêntica para usuário errado e senha errada: não
        // confirmamos qual dos dois está incorreto.
        return res.status(401).json({
            erro: "Usuário ou senha inválidos.",
            restantes: falha.bloqueado ? 0 : falha.restantes,
            esperarSegundos: falha.esperarSegundos,
        });
    }

    limiter.registrarSucesso(ip);

    const sessao = sessionStore.criar({
        usuario: conta.usuario,
        perfil: conta.perfil,
        ip: contexto.ip,
        userAgent: contexto.userAgent,
    });

    definirCookieGate(req, res, sessao.gateToken);

    console.log(
        `[auth] Login autorizado (usuario=${conta.usuario}, ip=${ip})`
    );

    res.json({
        token: sessao.token,
        usuario: sessao.usuario,
        perfil: sessao.perfil,
        expiraEm: new Date(
            sessao.criadaEm + sessionStore.TTL_ABSOLUTO_MS
        ).toISOString(),
        inatividadeSegundos: Math.floor(
            sessionStore.TTL_INATIVIDADE_MS / 1000
        ),
    });
});

// ------------------------------------------------------------------
// SESSÃO ATUAL
// ------------------------------------------------------------------

function tokenDoPedido(req) {
    const cabecalho = req.headers.authorization || "";

    if (cabecalho.startsWith("Bearer ")) {
        return cabecalho.slice(7).trim();
    }

    return null;
}

router.get("/me", (req, res) => {
    semCache(res);

    const sessao = sessionStore.validarToken(
        tokenDoPedido(req),
        contextoDoPedido(req)
    );

    if (!sessao) {
        return res.status(401).json({ erro: "Sessão inválida." });
    }

    res.json({
        usuario: sessao.usuario,
        perfil: sessao.perfil,
        expiraEm: new Date(
            sessao.criadaEm + sessionStore.TTL_ABSOLUTO_MS
        ).toISOString(),
    });
});

router.post("/ping", (req, res) => {
    semCache(res);

    const sessao = sessionStore.validarToken(
        tokenDoPedido(req),
        contextoDoPedido(req)
    );

    if (!sessao) {
        return res.status(401).json({ erro: "Sessão inválida." });
    }

    res.json({ ok: true });
});

// ------------------------------------------------------------------
// LOGOUT
// ------------------------------------------------------------------

router.post("/logout", (req, res) => {
    semCache(res);

    const token = tokenDoPedido(req);

    if (token) {
        sessionStore.destruirPorToken(token);
    }

    // Também derruba pelo cookie: garante que a portaria feche mesmo se
    // o token já tiver sumido do sessionStorage.
    const cookies = lerCookies(req);

    if (cookies[COOKIE_GATE]) {
        sessionStore.destruirPorGate(cookies[COOKIE_GATE]);
    }

    limparCookieGate(req, res);

    res.json({ ok: true });
});

module.exports = { router, servirLogin, tokenDoPedido };
