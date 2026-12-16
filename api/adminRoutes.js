// api/adminRoutes.js
//
// API da tela Servidor do painel (web/src/telas/Servidor.tsx), montada em
// /admin/api. Só rede interna (como todo o monitor) e só perfil admin:
// TODAS as rotas passam por exigirAdmin (token de sessão no header
// "Authorization: Bearer ...").
//
//   GET    /admin/api/trackers                       rastreadores + config do aparelho
//   GET    /admin/api/comandos                       catálogo de comandos permitidos
//   GET    /admin/api/tracker/:imei/comandos         fila + histórico de comandos
//   POST   /admin/api/tracker/:imei/comandos         { comando, parametros }
//   DELETE /admin/api/tracker/:imei/comandos/:id     cancela um comando na fila
//   GET    /admin/api/tracker/:imei/pacotes          estatística por protocolo/alarme
//   GET    /admin/api/tracker/:imei/raw?data=&limite= log bruto de um dia
//   GET    /admin/api/config                         chaves (mascaradas) e portas
//   PUT    /admin/api/config                         { senha, apiKey?, mapTilerKey?, tcpPort?, httpPort? }
//   POST   /admin/api/config/revelar                 { senha } -> { apiKey } (para configurar o app)
//   GET    /admin/api/conectar-app                   URL salva, sugestões e a lista de rastreadores do admin
//   POST   /admin/api/conectar-app/qr                { senha, url, rastreadores: [ids] } -> QR do app
//   GET    /admin/api/conectar-app/qr/estado?t=      o app já leu o QR?
//   /admin/api/usuarios/...                          gestão de usuários e permissões (api/usuariosRoutes.js)
//
// A configuração fica no .env (data/envConfig.js). Mudar e revelar pedem
// a senha do admin de novo, com o mesmo freio de força bruta do login.
// Gerar o QR "Conectar app" também pede: o app troca o QR pela chave da
// API (auth/pareamentoStore.js, api/pareamentoRoutes.js).

const express = require("express");

const trackerStore = require("../data/trackerStore");
const rawLog = require("../data/rawLog");
const commandService = require("../tcp/commandService");

const { listarCatalogo } = require("../tcp/commands");
const envConfig = require("../data/envConfig");
const userStore = require("../auth/userStore");
const userTrackerStore = require("../data/userTrackerStore");
const conectarAppStore = require("../data/conectarAppStore");
const pareamentoStore = require("../auth/pareamentoStore");
const limiter = require("../auth/loginLimiter");
const { enderecosParaCelular } = require("./webRoutes");
const { exigirAdmin, semCache, contextoDoPedido } = require("../auth/security");

const router = express.Router();

router.use(exigirAdmin);

router.use((req, res, next) => {
    semCache(res);
    next();
});

router.use("/usuarios", require("./usuariosRoutes"));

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

router.get("/trackers", (req, res) => {
    res.json(
        trackerStore.getAllTrackers().map((tracker) => ({
            imei: tracker.imei,
            online: tracker.online,
            lastSeen: tracker.lastSeen,
            gps: tracker.gps,
            lbs: tracker.lbs,
            deviceStatus: tracker.deviceStatus || {},
            deviceConfig: tracker.deviceConfig || {},
            comandosNaFila: (tracker.commands || []).filter((command) =>
                ["PENDENTE", "ENVIADO"].includes(command.status)
            ).length,
        }))
    );
});

router.get("/comandos", (req, res) => {
    res.json(listarCatalogo());
});

router.get("/tracker/:imei/comandos", (req, res) => {
    if (!trackerOr404(req, res)) return;

    res.json({
        imei: req.params.imei,
        comandos: commandService.listar(req.params.imei),
    });
});

router.post("/tracker/:imei/comandos", (req, res) => {
    if (!trackerOr404(req, res)) return;

    const corpo = req.body && typeof req.body === "object" ? req.body : {};

    resultado(
        res,
        commandService.enfileirar(
            req.params.imei,
            corpo.comando,
            corpo.parametros,
            { origem: "admin", solicitante: req.sessao?.usuario || "admin" }
        ),
        201
    );
});

router.delete("/tracker/:imei/comandos/:id", (req, res) => {
    if (!trackerOr404(req, res)) return;

    resultado(res, commandService.cancelar(req.params.imei, req.params.id));
});

router.get("/tracker/:imei/pacotes", (req, res) => {
    if (!trackerOr404(req, res)) return;

    res.json({
        imei: req.params.imei,
        ...trackerStore.getPacotes(req.params.imei),
    });
});

router.get("/tracker/:imei/raw", async (req, res, next) => {
    if (!trackerOr404(req, res)) return;

    const dia =
        typeof req.query.data === "string"
            ? req.query.data
            : rawLog.chaveDoDia(Date.now());

    const limite = Math.min(
        5000,
        Math.max(1, parseInt(req.query.limite, 10) || 500)
    );

    try {
        resultado(res, await rawLog.lerDia(req.params.imei, dia, limite));
    } catch (error) {
        next(error);
    }
});

// ------------------------------------------------------------------
// CONFIGURAÇÃO DO SERVIDOR (.env)
// ------------------------------------------------------------------

/** Confere a senha do admin logado. Se não conferir, já respondeu. */
async function senhaConfere(req, res) {
    const ip = contextoDoPedido(req).ip;
    const bloqueio = limiter.checar(ip);

    if (!bloqueio.permitido) {
        await limiter.atraso();
        res.status(429).json({ error: "Muitas tentativas. Tente novamente mais tarde.", esperarSegundos: bloqueio.esperarSegundos });
        return false;
    }

    const senha = (req.body || {}).senha;
    const conta = typeof senha === "string" && senha.length > 0 && senha.length <= 512
        ? await userStore.verificar(req.sessao.usuario, senha)
        : null;

    await limiter.atraso();

    if (!conta) {
        const falha = limiter.registrarFalha(ip);

        console.warn(`[admin] Senha errada ao mexer na configuração (usuario=${req.sessao.usuario}, ip=${ip})`);

        res.status(401).json({ error: "Senha incorreta.", restantes: falha.bloqueado ? 0 : falha.restantes });
        return false;
    }

    limiter.registrarSucesso(ip);

    return true;
}

router.get("/config", (req, res) => {
    res.json(envConfig.resumo());
});

router.put("/config", async (req, res, next) => {
    try {
        if (!(await senhaConfere(req, res))) return;

        const corpo = req.body || {};
        const mudancas = {};

        for (const campo of ["apiKey", "mapTilerKey", "tcpPort", "httpPort"]) {
            if (corpo[campo] !== undefined) mudancas[campo] = corpo[campo];
        }

        const result = envConfig.salvar(mudancas);

        if (result.error) {
            return res.status(400).json({ error: result.error });
        }

        // Só os nomes, nunca os valores.
        console.log(`[admin] Configuração alterada por ${req.sessao.usuario}: ${Object.keys(mudancas).join(", ")}`);

        res.json(result.value);
    } catch (error) {
        next(error);
    }
});

router.post("/config/revelar", async (req, res, next) => {
    try {
        if (!(await senhaConfere(req, res))) return;

        console.log(`[admin] Chave da API exibida para ${req.sessao.usuario}`);

        res.json({ apiKey: process.env.API_KEY || "" });
    } catch (error) {
        next(error);
    }
});

// ------------------------------------------------------------------
// CONECTAR APP (QR com a URL da API + token)
// ------------------------------------------------------------------
//
// O QR leva { app, v, url, token }. O aplicativo chama
// POST <url>/api/app/pareamento com o token e recebe a chave da API e
// os rastreadores escolhidos aqui (da lista do próprio admin).

const QR_APP = "cavalleta";
const QR_VERSAO = 1;

router.get("/conectar-app", (req, res) => {
    res.json({
        url: conectarAppStore.url(),
        // Endereços em que este painel foi aberto + IPs da rede local;
        // o admin escolhe um ou digita outro (DNS, VPN...).
        sugestoes: enderecosParaCelular(req),
        apiKeyDefinida: Boolean(process.env.API_KEY),
        rastreadores: userTrackerStore.listar(req.sessao.usuario).map((item) => ({
            id: item.id,
            nome: item.nome,
            imeiExibicao: userTrackerStore.imeiParaExibir(item.imei),
        })),
    });
});

router.post("/conectar-app/qr", async (req, res, next) => {
    try {
        const corpo = req.body || {};

        if (!process.env.API_KEY) {
            return res.status(400).json({ error: "Defina a chave da API (aba Configuração) antes de conectar o aplicativo." });
        }

        const url = conectarAppStore.normalizarUrl(corpo.url);

        if (!url) {
            return res.status(400).json({ error: conectarAppStore.ERRO_URL });
        }

        if (!Array.isArray(corpo.rastreadores) || corpo.rastreadores.some((id) => typeof id !== "string")) {
            return res.status(400).json({ error: "Lista de rastreadores inválida." });
        }

        if (!(await senhaConfere(req, res))) return;

        conectarAppStore.salvarUrl(url);

        // Só ids que existem na lista do admin.
        const daLista = new Set(userTrackerStore.listar(req.sessao.usuario).map((item) => item.id));
        const rastreadores = [...new Set(corpo.rastreadores)].filter((id) => daLista.has(id));

        const { token, expiraEm } = pareamentoStore.criar(req.sessao.usuario, { url, rastreadores });

        console.log(`[admin] QR "Conectar app" gerado por ${req.sessao.usuario} (${rastreadores.length} rastreador(es))`);

        res.status(201).json({
            qr: JSON.stringify({ app: QR_APP, v: QR_VERSAO, url, token }),
            token,
            url,
            expiraEm,
            rastreadores: rastreadores.length,
        });
    } catch (error) {
        next(error);
    }
});

router.get("/conectar-app/qr/estado", (req, res) => {
    const registro = pareamentoStore.consultar(req.query.t);

    // Só quem gerou o QR acompanha o resultado dele.
    if (!registro || registro.usuario !== String(req.sessao.usuario).toLowerCase()) {
        return res.json({ valido: false, usadoEm: null });
    }

    res.json({
        valido: true,
        expiraEm: new Date(registro.expiraEm).toISOString(),
        usadoEm: registro.usadoEm ? new Date(registro.usadoEm).toISOString() : null,
    });
});

module.exports = router;
