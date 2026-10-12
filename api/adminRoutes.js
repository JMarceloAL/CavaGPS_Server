// api/adminRoutes.js
//
// API da página de administração (public/admin.html), montada em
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

const express = require("express");

const trackerStore = require("../data/trackerStore");
const rawLog = require("../data/rawLog");
const commandService = require("../tcp/commandService");

const { listarCatalogo } = require("../tcp/commands");
const { exigirAdmin, semCache } = require("../auth/security");

const router = express.Router();

router.use(exigirAdmin);

router.use((req, res, next) => {
    semCache(res);
    next();
});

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

module.exports = router;
