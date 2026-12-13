// api/routes.js do Servidor

const express = require("express");

const router = express.Router();

const trackerStore =
    require("../data/trackerStore");

const apiKeyMiddleware =
    require("./middleware");

const historyStore =
    require("../data/historyStore");

const positionStore =
    require("../data/positionStore");

const commandRoutes =
    require("./commandRoutes");

const reportBuilder =
    require("../data/reportBuilder");

const dayRoutes =
    require("./dayRoutes");

const escopoDoUsuario =
    require("./escopoUsuario");

// Todas as rotas exigem x-api-key
router.use(apiKeyMiddleware);

// Sessão do painel web com perfil "usuario": só os IMEIs da própria
// lista (ver api/escopoUsuario.js)
router.use(escopoDoUsuario);

// Comandos ao rastreador (consultas livres; configuração e controle
// pedem login — ver api/commandRoutes.js)
router.use(commandRoutes);

// Histórico por dia da tela Histórico (ver api/dayRoutes.js)
router.use(dayRoutes);

// ============================================================
// TRACKERS
// ============================================================

router.get(
    "/trackers",
    (req, res) => {
        const permitidos =
            req.imeisPermitidos;

        const trackers =
            trackerStore
                .getAllTrackers()
                .filter(
                    (tracker) =>
                        !permitidos ||
                        permitidos.has(tracker.imei)
                )
                .map(
                    trackerStore.toPublic
                );

        res.json(trackers);
    }
);

// ============================================================
// TRACKER COMPLETO
// ============================================================

router.get(
    "/tracker/:imei",
    (req, res) => {
        const tracker =
            trackerStore.getTracker(
                req.params.imei
            );

        if (!tracker) {
            return res
                .status(404)
                .json({
                    error:
                        "Tracker não encontrado"
                });
        }

        res.json(
            trackerStore.toPublic(
                tracker
            )
        );
    }
);

// ============================================================
// LOCALIZAÇÃO ATUAL
// ============================================================

router.get(
    "/location/:imei",
    (req, res) => {
        const tracker =
            trackerStore.getTracker(
                req.params.imei
            );

        if (
            !tracker ||
            !tracker.gps
        ) {
            return res
                .status(404)
                .json({
                    error:
                        "Localização não encontrada para esse IMEI"
                });
        }

        res.json({
            imei:
                tracker.imei,

            online:
                tracker.online,

            lastSeen:
                tracker.lastSeen,

            ...tracker.gps
        });
    }
);

// ============================================================
// 10 ÚLTIMAS LOCALIZAÇÕES PARADAS
// ============================================================

router.get(
    "/tracker/:imei/stopped-locations",
    (req, res) => {
        const tracker =
            trackerStore.getTracker(
                req.params.imei
            );

        if (!tracker) {
            return res
                .status(404)
                .json({
                    error:
                        "Tracker não encontrado"
                });
        }

        res.json({
            imei:
                req.params.imei,

            total:
                trackerStore
                    .getStoppedLocations(
                        req.params.imei
                    )
                    .length,

            locations:
                trackerStore
                    .getStoppedLocations(
                        req.params.imei
                    )
        });
    }
);

// ============================================================
// 10 ÚLTIMAS ROTAS
// ============================================================
//
// Retorna o resumo das rotas.
// Os pontos completos são obtidos em /routes/:routeId
//

router.get(
    "/tracker/:imei/routes",
    (req, res) => {
        const tracker =
            trackerStore.getTracker(
                req.params.imei
            );

        if (!tracker) {
            return res
                .status(404)
                .json({
                    error:
                        "Tracker não encontrado"
                });
        }

        res.json({
            imei:
                req.params.imei,

            total:
                trackerStore
                    .getRoutes(
                        req.params.imei
                    )
                    .length,

            routes:
                trackerStore.getRoutes(
                    req.params.imei
                )
        });
    }
);

// ============================================================
// ROTA ESPECÍFICA
// ============================================================

router.get(
    "/tracker/:imei/routes/:routeId",
    (req, res) => {
        const route =
            trackerStore.getRoute(
                req.params.imei,
                req.params.routeId
            );

        if (!route) {
            return res
                .status(404)
                .json({
                    error:
                        "Rota não encontrada"
                });
        }

        res.json(route);
    }
);

// ============================================================
// SINCRONIZAÇÃO COMPLETA
// ============================================================
//
// O aplicativo pode chamar essa rota quando:
// - abrir o rastreador
// - conectar novamente ao servidor
// - recuperar conexão
//
// Ela entrega:
// GPS atual
// status
// movimento
// 10 localizações paradas
// 10 rotas
//

router.get(
    "/tracker/:imei/sync",
    (req, res) => {
        const data =
            trackerStore.getSyncData(
                req.params.imei
            );

        if (!data) {
            return res
                .status(404)
                .json({
                    error:
                        "Tracker não encontrado"
                });
        }

        res.json(data);
    }
);

// ============================================================
// HELPERS
// ============================================================

function trackerOr404(req, res) {
    const tracker =
        trackerStore.getTracker(
            req.params.imei
        );

    if (!tracker) {
        res
            .status(404)
            .json({
                error:
                    "Tracker não encontrado"
            });

        return null;
    }

    return tracker;
}

function brasiliaDateKey(date) {
    return new Date(
        date.getTime() - 3 * 60 * 60 * 1000
    )
        .toISOString()
        .slice(0, 10);
}

// ============================================================
// STATUS DO APARELHO
// ============================================================
//
// Ignição, alimentação externa, relé (óleo/energia), nível de
// tensão, sinal GSM — pro painel de status do app.
//

router.get(
    "/tracker/:imei/status",
    (req, res) => {
        const tracker = trackerOr404(req, res);

        if (!tracker) return;

        res.json({
            imei: tracker.imei,
            online: tracker.online,
            lastSeen: tracker.lastSeen,
            gps: tracker.gps,
            deviceStatus: tracker.deviceStatus || {}
        });
    }
);

// ============================================================
// EVENTOS (alertas e alarmes)
// ============================================================
//
// ?limit=50 (máx 200)  ?since=<ISO> (só os criados depois)
//

router.get(
    "/tracker/:imei/events",
    (req, res) => {
        if (!trackerOr404(req, res)) return;

        const limit = Math.min(
            200,
            Math.max(1, parseInt(req.query.limit, 10) || 50)
        );

        const since =
            typeof req.query.since === "string"
                ? req.query.since
                : null;

        res.json({
            imei: req.params.imei,
            events: trackerStore.getEvents(
                req.params.imei,
                { limit, since }
            )
        });
    }
);

// ============================================================
// CONFIGURAÇÕES DE ALERTA
// ============================================================

router.get(
    "/tracker/:imei/settings",
    (req, res) => {
        if (!trackerOr404(req, res)) return;

        res.json(
            trackerStore.getSettings(
                req.params.imei
            )
        );
    }
);

router.put(
    "/tracker/:imei/settings",
    (req, res) => {
        if (!trackerOr404(req, res)) return;

        if (!req.body || typeof req.body !== "object") {
            return res
                .status(400)
                .json({ error: "Corpo inválido" });
        }

        res.json(
            trackerStore.updateSettings(
                req.params.imei,
                req.body
            )
        );
    }
);

// ============================================================
// CERCAS VIRTUAIS
// ============================================================

function geofenceResult(res, result, status = 200) {
    if (result.error) {
        return res
            .status(result.notFound ? 404 : 400)
            .json({ error: result.error });
    }

    return res.status(status).json(result.value);
}

router.get(
    "/tracker/:imei/geofences",
    (req, res) => {
        if (!trackerOr404(req, res)) return;

        res.json({
            imei: req.params.imei,
            geofences: trackerStore.getGeofences(
                req.params.imei
            )
        });
    }
);

router.post(
    "/tracker/:imei/geofences",
    (req, res) => {
        geofenceResult(
            res,
            trackerStore.addGeofence(
                req.params.imei,
                req.body
            ),
            201
        );
    }
);

router.put(
    "/tracker/:imei/geofences/:id",
    (req, res) => {
        geofenceResult(
            res,
            trackerStore.updateGeofence(
                req.params.imei,
                req.params.id,
                req.body
            )
        );
    }
);

router.delete(
    "/tracker/:imei/geofences/:id",
    (req, res) => {
        const removed =
            trackerStore.deleteGeofence(
                req.params.imei,
                req.params.id
            );

        if (!removed) {
            return res
                .status(404)
                .json({ error: "Cerca não encontrada" });
        }

        res.json({ removed: true });
    }
);

// ============================================================
// RELATÓRIO
// ============================================================
//
// ?from=AAAA-MM-DD&to=AAAA-MM-DD (horário de Brasília, inclusivo).
// Sem datas: últimos 7 dias.
//

router.get(
    "/tracker/:imei/report",
    async (req, res, next) => {
        if (!trackerOr404(req, res)) return;

        const hoje = new Date();

        const to =
            typeof req.query.to === "string"
                ? req.query.to
                : brasiliaDateKey(hoje);

        const from =
            typeof req.query.from === "string"
                ? req.query.from
                : brasiliaDateKey(
                    new Date(hoje.getTime() - 6 * 24 * 60 * 60 * 1000)
                );

        let report;

        try {
            // Relatório básico + médias, horários, alertas, paradas e
            // comparação (ver data/reportBuilder.js).
            report =
                await reportBuilder.buildFullReport(
                    req.params.imei,
                    from,
                    to
                );
        } catch (error) {
            return next(error);
        }

        if (report.error) {
            return res
                .status(400)
                .json({ error: report.error });
        }

        res.json(report);
    }
);

// ============================================================
// HISTÓRICO COMPLETO DE POSIÇÕES (um dia)
// ============================================================
//
// ?date=AAAA-MM-DD (horário de Brasília). Sem data: hoje.
// Todas as posições válidas do dia, em ordem de horário — inclusive as
// que chegaram atrasadas (buffer do rastreador), com `atrasado: true`.
//

router.get(
    "/tracker/:imei/positions",
    async (req, res, next) => {
        if (!trackerOr404(req, res)) return;

        const date =
            typeof req.query.date === "string"
                ? req.query.date
                : brasiliaDateKey(new Date());

        try {
            const result =
                await positionStore.lerDia(
                    req.params.imei,
                    date
                );

            if (result.error) {
                return res
                    .status(400)
                    .json({ error: result.error });
            }

            res.json({
                imei: req.params.imei,
                date,
                total: result.value.length,
                positions: result.value
            });
        } catch (error) {
            next(error);
        }
    }
);

module.exports = router;