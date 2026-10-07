// api/middleware.js
//
// Protege as rotas da API. Existem dois jeitos válidos de se
// identificar:
//
//   1. header "x-api-key: <API_KEY>"        -> usado pelo aplicativo
//   2. header "Authorization: Bearer <token>" -> usado pelo monitor no
//      navegador, depois de passar pela tela de login
//
// O navegador nunca guarda a API_KEY: ele troca a senha por um token
// de sessão de curta duração. Assim, se alguém abrir o DevTools numa
// máquina emprestada, o que estiver lá dentro expira sozinho e não
// serve para configurar rastreador nenhum.

const crypto = require("crypto");

const sessionStore = require("../auth/sessionStore");
const { contextoDoPedido, semCache } = require("../auth/security");

function iguaisEmTempoConstante(a, b) {
    const ha = crypto.createHash("sha256").update(String(a)).digest();
    const hb = crypto.createHash("sha256").update(String(b)).digest();

    return crypto.timingSafeEqual(ha, hb);
}

function apiKeyMiddleware(req, res, next) {
    semCache(res);

    const chaveEsperada = process.env.API_KEY;

    if (!chaveEsperada) {
        // Falha de configuração do servidor, não do cliente.
        console.error("API_KEY não configurada no .env");
        return res.status(500).json({ error: "Servidor mal configurado" });
    }

    // ---------------------------------------------------------------
    // 1. Token de sessão (monitor no navegador)
    // ---------------------------------------------------------------

    const autorizacao = req.headers.authorization || "";

    if (autorizacao.startsWith("Bearer ")) {
        const token = autorizacao.slice(7).trim();

        const sessao = sessionStore.validarToken(
            token,
            contextoDoPedido(req)
        );

        if (sessao) {
            req.sessao = sessao;
            return next();
        }

        return res
            .status(401)
            .json({ error: "Sessão expirada ou inválida" });
    }

    // ---------------------------------------------------------------
    // 2. API key direta (aplicativo)
    // ---------------------------------------------------------------

    const chaveEnviada = req.header("x-api-key");

    const formatoOk =
        typeof chaveEnviada === "string" &&
        chaveEnviada.length > 0 &&
        chaveEnviada.length <= 512;

    if (!formatoOk || !iguaisEmTempoConstante(chaveEnviada, chaveEsperada)) {
        return res
            .status(401)
            .json({ error: "API key inválida ou ausente" });
    }

    next();
}

module.exports = apiKeyMiddleware;