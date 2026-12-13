// auth/authRoutes.js
//
// Rotas públicas de autenticação (só rede interna, como todo o monitor).
//
//   GET  /auth/estado       -> { configurado }: já existe algum usuário?
//   POST /auth/configurar   -> cria o primeiro usuário (admin) e entra
//   POST /auth/login        -> valida usuário/senha e abre a sessão
//   POST /auth/trocar-senha -> troca a senha (pede a atual) e entra
//   POST /auth/logout       -> encerra a sessão
//   GET  /auth/me           -> confirma que o token ainda vale
//   POST /auth/ping         -> renova o tempo de inatividade
//   GET  /auth/perfil       -> { usuario, perfil, nome, foto } da sessão
//   PUT  /auth/perfil       -> { nome }: nome de exibição ("" apaga)
//   PUT  /auth/perfil/foto  -> corpo = a imagem (image/jpeg|png|webp)
//   DELETE /auth/perfil/foto -> tira a foto
//
// O perfil não muda o usuário de login (ver userStore.js). A foto vem
// como imagem pura, não JSON: o limite de 10 KB do JSON (api/apiServer.js)
// continua valendo para todo o resto.
//
// Usuários e senhas ficam em auth/userStore.js (data/users.json). A
// API_KEY do .env NÃO é mais usada como senha — ela serve só para o
// aplicativo chamar a API.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");

const sessionStore = require("./sessionStore");
const commandSessionStore = require("./commandSessionStore");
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

/**
 * Freio de força bruta: devolve true (e já respondeu 429) se o IP está
 * bloqueado.
 */
async function bloqueado(res, ip) {
    const bloqueio = limiter.checar(ip);

    if (bloqueio.permitido) {
        return false;
    }

    await limiter.atraso();

    res.status(429).json({
        erro: "Muitas tentativas. Tente novamente mais tarde.",
        esperarSegundos: bloqueio.esperarSegundos,
    });

    return true;
}

/** Abre a sessão do monitor e responde com o token. */
function abrirSessao(req, res, conta, contexto) {
    userStore.registrarAcesso(conta.usuario);

    const sessao = sessionStore.criar({
        usuario: conta.usuario,
        perfil: conta.perfil,
        ip: contexto.ip,
        userAgent: contexto.userAgent,
    });

    definirCookieGate(req, res, sessao.gateToken);

    console.log(
        `[auth] Login autorizado (usuario=${conta.usuario}, ip=${contexto.ip})`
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
// PRIMEIRA EXECUÇÃO
// ------------------------------------------------------------------
//
// Sem nenhum usuário cadastrado, a tela de login vira "criar o
// administrador". Só funciona enquanto não houver usuário: depois do
// primeiro, /auth/configurar responde 409 para sempre.

router.get("/estado", (req, res) => {
    semCache(res);

    res.json({ configurado: !userStore.precisaConfigurar() });
});

router.post("/configurar", async (req, res) => {
    const contexto = contextoDoPedido(req);

    semCache(res);

    if (await bloqueado(res, contexto.ip)) {
        return;
    }

    if (!userStore.precisaConfigurar()) {
        return res.status(409).json({
            erro: "O servidor já tem um usuário cadastrado. Entre com ele.",
        });
    }

    const corpo = req.body || {};
    const usuario = typeof corpo.usuario === "string" ? corpo.usuario.trim() : "";
    const senha = typeof corpo.senha === "string" ? corpo.senha : "";

    let conta;

    try {
        conta = await userStore.criarPrimeiroAdmin({ usuario, senha });
    } catch (error) {
        const jaConfigurado = error.codigo === "JA_CONFIGURADO";

        return res.status(jaConfigurado ? 409 : 400).json({
            erro: error.message,
        });
    }

    console.log(
        `[auth] Primeiro usuário criado (usuario=${conta.usuario}, ip=${contexto.ip})`
    );

    abrirSessao(req, res, conta, contexto);
});

// ------------------------------------------------------------------
// LOGIN
// ------------------------------------------------------------------

router.post("/login", async (req, res) => {
    const contexto = contextoDoPedido(req);
    const ip = contexto.ip;

    semCache(res);

    if (await bloqueado(res, ip)) {
        return;
    }

    if (userStore.precisaConfigurar()) {
        return res.status(409).json({
            erro: "Nenhum usuário cadastrado. Crie o administrador.",
            configurar: true,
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
    const conta = await userStore.verificarLogin(usuario, senha);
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

    // Bloqueado pelo administrador (tela Usuários): a senha confere,
    // mas não entra.
    if (conta.bloqueado) {
        console.warn(`[auth] Login de usuário bloqueado (usuario=${conta.usuario}, ip=${ip})`);

        return res.status(403).json({ erro: "Usuário bloqueado pelo administrador." });
    }

    // Senha padrão (admin/admin antigo) ou provisória (definida pelo
    // admin na tela Usuários): só entra depois de trocar (a tela de
    // login mostra os campos).
    if (conta.trocarSenha) {
        console.warn(
            `[auth] Login com senha padrão ou provisória (usuario=${conta.usuario}, ip=${ip}): troca obrigatória`
        );

        return res.status(403).json({
            erro: "Esta senha é provisória. Crie uma senha nova para entrar.",
            trocarSenha: true,
        });
    }

    abrirSessao(req, res, conta, contexto);
});

// ------------------------------------------------------------------
// TROCAR SENHA
// ------------------------------------------------------------------
//
// Pede usuário + senha atual (não depende de sessão), então serve tanto
// para a troca obrigatória da senha padrão quanto para a troca normal.
// Conta como tentativa de login no freio de força bruta. Depois de
// trocar, as sessões abertas com a senha antiga caem e uma nova é
// aberta para quem trocou.

router.post("/trocar-senha", async (req, res) => {
    const contexto = contextoDoPedido(req);
    const ip = contexto.ip;

    semCache(res);

    if (await bloqueado(res, ip)) {
        return;
    }

    const corpo = req.body || {};

    const usuarioOk = textoValido(corpo.usuario, LIMITE_USUARIO);
    const atualOk = textoValido(corpo.senhaAtual, LIMITE_SENHA);

    const usuario = usuarioOk ? corpo.usuario.trim() : "";
    const senhaAtual = atualOk ? corpo.senhaAtual : "";
    const senhaNova = typeof corpo.senhaNova === "string" ? corpo.senhaNova : "";

    let conta;

    try {
        conta = await userStore.trocarSenha(usuario, senhaAtual, senhaNova);
    } catch (error) {
        await limiter.atraso();

        return res.status(400).json({ erro: error.message });
    }

    await limiter.atraso();

    if (!usuarioOk || !atualOk || !conta) {
        const falha = limiter.registrarFalha(ip);

        console.warn(
            `[auth] Troca de senha recusada (ip=${ip}, tentativas restantes=${falha.restantes})`
        );

        return res.status(401).json({
            erro: "Usuário ou senha atual inválidos.",
            restantes: falha.bloqueado ? 0 : falha.restantes,
            esperarSegundos: falha.esperarSegundos,
        });
    }

    limiter.registrarSucesso(ip);

    const derrubadas =
        sessionStore.destruirPorUsuario(conta.usuario) +
        commandSessionStore.destruirPorUsuario(conta.usuario);

    console.log(
        `[auth] Senha trocada (usuario=${conta.usuario}, ip=${ip}, sessões encerradas=${derrubadas})`
    );

    abrirSessao(req, res, conta, contexto);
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

// ------------------------------------------------------------------
// PERFIL (nome de exibição e foto)
// ------------------------------------------------------------------

/** Sessão do pedido, ou responde 401 e devolve null. */
function sessaoOu401(req, res) {
    semCache(res);

    const sessao = sessionStore.validarToken(
        tokenDoPedido(req),
        contextoDoPedido(req)
    );

    if (!sessao) {
        res.status(401).json({ erro: "Sessão inválida." });
        return null;
    }

    return sessao;
}

function responderPerfil(res, perfil) {
    if (!perfil) {
        return res.status(404).json({ erro: "Usuário não encontrado." });
    }

    return res.json(perfil);
}

const lerImagem = express.raw({
    type: Object.keys(userStore.TIPOS_FOTO),
    limit: userStore.FOTO_MAX_BYTES,
});

/** express.raw com a resposta de erro no formato das rotas /auth. */
function receberFoto(req, res, next) {
    lerImagem(req, res, (erro) => {
        if (erro) {
            return res.status(erro.status === 413 ? 413 : 400).json({
                erro: erro.status === 413
                    ? `Foto grande demais (máximo ${Math.round(userStore.FOTO_MAX_BYTES / 1024)} KB).`
                    : "Não consegui ler a foto.",
            });
        }

        next();
    });
}

router.get("/perfil", (req, res) => {
    const sessao = sessaoOu401(req, res);

    if (sessao) {
        responderPerfil(res, userStore.perfilDe(sessao.usuario));
    }
});

router.put("/perfil", (req, res) => {
    const sessao = sessaoOu401(req, res);

    if (!sessao) return;

    try {
        responderPerfil(res, userStore.alterarNome(sessao.usuario, (req.body || {}).nome));
    } catch (error) {
        res.status(400).json({ erro: error.message });
    }
});

router.put("/perfil/foto", receberFoto, (req, res) => {
    const sessao = sessaoOu401(req, res);

    if (!sessao) return;

    const tipo = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();

    try {
        responderPerfil(res, userStore.alterarFoto(sessao.usuario, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), tipo));
    } catch (error) {
        res.status(400).json({ erro: error.message });
    }
});

router.delete("/perfil/foto", (req, res) => {
    const sessao = sessaoOu401(req, res);

    if (sessao) {
        responderPerfil(res, userStore.alterarFoto(sessao.usuario, null));
    }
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
