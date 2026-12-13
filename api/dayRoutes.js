// api/dayRoutes.js
//
// Histórico por dia para a tela Histórico do app (montado em /api,
// depois da x-api-key). Sem limite de quantidade: tudo do dia escolhido,
// por RETENCAO_DIAS (ver data/dayHistory.js).
//
//   GET /api/tracker/:imei/history/day/:date        rotas, paradas e alertas do dia (AAAA-MM-DD)
//   GET /api/tracker/:imei/history/days?month=      dias com dados de um mês (AAAA-MM), para o calendário
//   GET /api/tracker/:imei/history/routes/:routeId  uma rota com TODOS os pontos
//
// As rotas antigas (/routes, /stopped-locations, /events) continuam
// iguais para o app já instalado.

const express = require("express");

const trackerStore = require("../data/trackerStore");
const historyStore = require("../data/historyStore");
const dayHistory = require("../data/dayHistory");

const router = express.Router();

function trackerOr404(req, res) {
    const tracker = trackerStore.getTracker(req.params.imei);

    if (!tracker) {
        res.status(404).json({ error: "Tracker não encontrado" });
        return null;
    }

    return tracker;
}

/** Resumo da rota em andamento (sem os pontos), ou null. */
function rotaEmAndamento(imei) {
    return trackerStore.getRoutes(imei).find((rota) => !rota.finishedAt) || null;
}

router.get("/tracker/:imei/history/day/:date", async (req, res, next) => {
    if (!trackerOr404(req, res)) return;

    try {
        const result = await dayHistory.lerDia(req.params.imei, req.params.date, {
            rotaEmAndamento: rotaEmAndamento(req.params.imei),
        });

        if (result.error) {
            return res.status(400).json({ error: result.error });
        }

        res.json(result.value);
    } catch (error) {
        next(error);
    }
});

router.get("/tracker/:imei/history/days", async (req, res, next) => {
    if (!trackerOr404(req, res)) return;

    try {
        const result = await dayHistory.diasDoMes(req.params.imei, String(req.query.month || ""));

        if (result.error) {
            return res.status(400).json({ error: result.error });
        }

        res.json(result.value);
    } catch (error) {
        next(error);
    }
});

router.get("/tracker/:imei/history/routes/:routeId", async (req, res, next) => {
    if (!trackerOr404(req, res)) return;

    const { imei, routeId } = req.params;

    // Rota finalizada (histórico) ou em andamento / recente (memória).
    const naMemoria = trackerStore.getRoute(imei, routeId);
    const resumo = historyStore.findRoute(imei, routeId) || naMemoria;

    if (!resumo) {
        return res.status(404).json({ error: "Rota não encontrada" });
    }

    try {
        let points = await dayHistory.pontosDaRota(imei, resumo);

        // Rotas de antes do histórico de posições (12/10/2026): usa os
        // pontos guardados na rota, se ainda estiver entre as recentes,
        // ou só o início e o fim.
        if (points.length < 2) {
            points = naMemoria?.points?.length
                ? naMemoria.points
                : [resumo.startLocation, resumo.endLocation].filter(Boolean);
        }

        const { points: _ignorados, ...semPontos } = resumo;

        res.json({ ...semPontos, points });
    } catch (error) {
        next(error);
    }
});

module.exports = router;
