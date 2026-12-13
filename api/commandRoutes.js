// api/commandRoutes.js
//
// Comandos ao rastreador pelo aplicativo, pela internet (montado em
// /api, depois da x-api-key). Mesmo catálogo FECHADO do painel admin
// (tcp/commands.js) e mesma fila (tcp/commandService.js).
//
//   GET    /api/comandos                        catálogo (grupo, parâmetros, faixas)
//   POST   /api/comandos/sessao                 { usuario, senha } -> token de comandos
//   DELETE /api/comandos/sessao                 encerra o token (header x-comando-token)
//   GET    /api/tracker/:imei/comandos          histórico/fila (?limite=20&automaticos=0)
//   GET    /api/tracker/:imei/comandos/:id      um comando
//   POST   /api/tracker/:imei/comandos          { comando, parametros }
//   DELETE /api/tracker/:imei/comandos/:id      cancela um comando que ainda não saiu
//
// Grupos:
//   consulta              basta a x-api-key
//   configuracao/controle exigem login: header "x-comando-token" (de
//                         POST /comandos/sessao, com usuário e senha do
//                         servidor) ou a sessão do monitor no navegador
//
// O token NÃO vai no "Authorization: Bearer": esse header já é a sessão
// do monitor no middleware da API.

const express = require("express");

const trackerStore = require("../data/trackerStore");
const commandService = require("../tcp/commandService");
const userStore = require("../auth/userStore");
const limiter = require("../auth/loginLimiter");
const commandSessionStore = require("../auth/commandSessionStore");

const { CATALOGO, listarCatalogo } = require("../tcp/commands");
const { contextoDoPedido } = require("../auth/security");

const router = express.Router();

const LIMITE_USUARIO = 64;
const LIMITE_SENHA = 512;

const GRUPO_LIVRE = "consulta";

function textoValido(valor, limite) {
    return (
        typeof valor === "string" &&
        valor.length > 0 &&
        valor.length <= limite
    );
}

function trackerOr404(req, res) {
    const tracker = trackerStore.getTracker(req.params.imei);

    if (!tracker) {
        res.status(404).json({ error: "Tracker não encontrado" });
        return null;
    }

    return tracker;
}

function resultado(res, result, status = 200) {
    if (result.error) {
        return res
            .status(result.notFound ? 404 : 400)
            .json({ error: result.error });
    }

    return res.status(status).json(result.value);
}

/**
 * Quem está mandando o comando protegido: sessão do monitor (o
 * middleware já validou o Bearer) ou token de comandos. null = ninguém.
 */
function quemAutorizou(req) {
    if (req.sessao) {
        return { usuario: req.sessao.usuario, origem: "monitor" };
    }

    const sessao = commandSessionStore.validar(req.header("x-comando-token"));

    return sessao ? { usuario: sessao.usuario, origem: "app" } : null;
}

// ------------------------------------------------------------------
// CATÁLOGO
// ------------------------------------------------------------------

router.get("/comandos", (req, res) => {
    res.json(listarCatalogo());
});

// ------------------------------------------------------------------
// SESSÃO DE COMANDOS
// ------------------------------------------------------------------
//
// Mesmo freio de força bruta do login do monitor (por IP). As
// respostas seguem o login do monitor: 401 genérico, 403 quando a
// conta ainda usa a senha padrão, 409 sem usuário cadastrado.

router.post("/comandos/sessao", async (req, res) => {
    const ip = contextoDoPedido(req).ip;

    const bloqueio = limiter.checar(ip);

    if (!bloqueio.permitido) {
        await limiter.atraso();

        return res.status(429).json({
            error: "Muitas tentativas. Tente novamente mais tarde.",
            esperarSegundos: bloqueio.esperarSegundos,
        });
    }

    if (userStore.precisaConfigurar()) {
        return res.status(409).json({
            error: "O servidor ainda não tem usuário. Crie o administrador no monitor (rede interna).",
            configurar: true,
        });
    }

    const corpo = req.body && typeof req.body === "object" ? req.body : {};

    const usuarioOk = textoValido(corpo.usuario, LIMITE_USUARIO);
    const senhaOk = textoValido(corpo.senha, LIMITE_SENHA);

    const conta = await userStore.verificar(
        usuarioOk ? corpo.usuario.trim() : "",
        senhaOk ? corpo.senha : ""
    );

    await limiter.atraso();

    if (!usuarioOk || !senhaOk || !conta) {
        const falha = limiter.registrarFalha(ip);

        console.warn(
            `[comandos] Login recusado (ip=${ip}, tentativas restantes=${falha.restantes})`
        );

        return res.status(401).json({
            error: "Usuário ou senha inválidos.",
            restantes: falha.bloqueado ? 0 : falha.restantes,
            esperarSegundos: falha.esperarSegundos,
        });
    }

    limiter.registrarSucesso(ip);

    if (conta.trocarSenha) {
        return res.status(403).json({
            error: "Esta conta ainda usa a senha padrão. Troque a senha no monitor (rede interna) antes de mandar comandos.",
            trocarSenha: true,
        });
    }

    const sessao = commandSessionStore.criar(conta);

    console.log(`[comandos] Sessão aberta (usuario=${conta.usuario}, ip=${ip})`);

    res.json({
        token: sessao.token,
        usuario: sessao.usuario,
        expiraEm: new Date(sessao.expiraEm).toISOString(),
    });
});

router.delete("/comandos/sessao", (req, res) => {
    commandSessionStore.destruir(req.header("x-comando-token"));

    res.json({ ok: true });
});

// ------------------------------------------------------------------
// COMANDOS DE UM RASTREADOR
// ------------------------------------------------------------------

router.get("/tracker/:imei/comandos", (req, res) => {
    if (!trackerOr404(req, res)) return;

    const limite = Math.min(100, Math.max(1, parseInt(req.query.limite, 10) || 20));
    const semAutomaticos = req.query.automaticos === "0";

    const comandos = (commandService.listar(req.params.imei) || [])
        .filter((comando) => !semAutomaticos || comando.origem !== "automatico")
        .slice(0, limite);

    res.json({ imei: req.params.imei, comandos });
});

router.get("/tracker/:imei/comandos/:id", (req, res) => {
    if (!trackerOr404(req, res)) return;

    const comando = (commandService.listar(req.params.imei) || []).find(
        (item) => item.id === req.params.id
    );

    if (!comando) {
        return res.status(404).json({ error: "Comando não encontrado" });
    }

    res.json(comando);
});

router.post("/tracker/:imei/comandos", (req, res) => {
    if (!trackerOr404(req, res)) return;

    const corpo = req.body && typeof req.body === "object" ? req.body : {};
    const item = CATALOGO.find((comando) => comando.id === String(corpo.comando || ""));

    // Comando desconhecido segue para o enfileirar, que recusa com 400.
    let autor = { usuario: "app", origem: "app" };

    // Perfil "usuario" com permissão só de consultas (tela Usuários).
    if (item && item.grupo !== GRUPO_LIVRE && req.permissoes && req.permissoes.comandos !== "completo") {
        return res.status(403).json({ error: "Sua conta só pode enviar consultas ao rastreador." });
    }

    if (item && item.grupo !== GRUPO_LIVRE) {
        autor = quemAutorizou(req);

        if (!autor) {
            return res.status(401).json({
                error: "Entre com o usuário e a senha do servidor para mandar este comando.",
                exigeLogin: true,
            });
        }
    } else if (req.sessao) {
        autor = { usuario: req.sessao.usuario, origem: "monitor" };
    }

    resultado(
        res,
        commandService.enfileirar(req.params.imei, corpo.comando, corpo.parametros, {
            origem: autor.origem,
            solicitante: autor.usuario,
        }),
        201
    );
});

router.delete("/tracker/:imei/comandos/:id", (req, res) => {
    if (!trackerOr404(req, res)) return;

    resultado(res, commandService.cancelar(req.params.imei, req.params.id));
});

module.exports = router;
