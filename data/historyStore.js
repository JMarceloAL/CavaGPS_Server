// data/historyStore.js
//
// Histórico PERMANENTE de rotas, para os relatórios.
//
// O store.json guarda só as 10 últimas rotas (com todos os pontos),
// pra tela de histórico do app. Aqui fica o resumo de TODAS as rotas
// finalizadas (sem os pontos), um arquivo por rastreador, no formato
// JSONL (uma rota por linha, só acrescentando no fim):
//
//   data/history/<imei>.jsonl
//
// Sem dependência nativa (nada pra compilar no servidor). Cada linha
// tem ~300 bytes — 20 rotas por dia dão ~2 MB por ano.

const fs = require("fs");
const path = require("path");

// GPS_DATA_DIR só existe para os testes não tocarem nos dados reais.
const HISTORY_DIR = path.join(process.env.GPS_DATA_DIR || __dirname, "history");

// Os relatórios agrupam por dia no horário de Brasília (UTC-3, sem
// horário de verão desde 2019).
const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

const MAX_REPORT_DAYS = 366;

// imei -> Set de ids já gravados (evita gravar a mesma rota duas vezes).
const knownIds = new Map();

function fileFor(imei) {
    const safeImei = String(imei).replace(/[^0-9A-Za-z]/g, "");

    return path.join(HISTORY_DIR, `${safeImei}.jsonl`);
}

function readAll(imei) {
    const file = fileFor(imei);

    if (!fs.existsSync(file)) {
        return [];
    }

    return fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
            try {
                return JSON.parse(line);
            } catch {
                // Linha corrompida (ex: queda de energia no meio da
                // escrita) — ignora só ela.
                return null;
            }
        })
        .filter(Boolean);
}

function idsFor(imei) {
    if (!knownIds.has(imei)) {
        knownIds.set(
            imei,
            new Set(readAll(imei).map((route) => route.id))
        );
    }

    return knownIds.get(imei);
}

function pickPosition(location) {
    if (!location) {
        return null;
    }

    return {
        latitude: location.latitude,
        longitude: location.longitude,
    };
}

function summarize(route) {
    return {
        id: route.id,
        imei: route.imei,
        startedAt: route.startedAt,
        finishedAt: route.finishedAt,
        durationSeconds: Number(route.durationSeconds) || 0,
        distanceKm: Math.round((Number(route.distanceKm) || 0) * 1000) / 1000,
        maxSpeed: Number(route.maxSpeed) || 0,
        startSource: route.startSource || null,
        startLocation: pickPosition(route.startLocation),
        endLocation: pickPosition(route.endLocation),
    };
}

/**
 * Grava o resumo de uma rota FINALIZADA (rota em andamento é
 * ignorada). Chamar de novo para a mesma rota não duplica.
 */
function appendRoute(route) {
    if (!route || !route.finishedAt || !route.imei) {
        return;
    }

    try {
        fs.mkdirSync(HISTORY_DIR, { recursive: true });

        const ids = idsFor(route.imei);

        if (ids.has(route.id)) {
            return;
        }

        fs.appendFileSync(
            fileFor(route.imei),
            JSON.stringify(summarize(route)) + "\n",
            "utf8"
        );

        ids.add(route.id);
    } catch (error) {
        console.error(
            "[historyStore] Erro ao gravar rota no histórico:",
            error.message
        );
    }
}

/**
 * Na inicialização: garante que as rotas já finalizadas que estão no
 * store.json também estejam no histórico (ex: rotas de antes desse
 * recurso existir).
 */
function backfill(routes) {
    for (const route of routes || []) {
        appendRoute(route);
    }
}

function localDateKey(isoDate) {
    const timestamp = new Date(isoDate).getTime();

    if (!Number.isFinite(timestamp)) {
        return null;
    }

    return new Date(timestamp + BRASILIA_OFFSET_MS)
        .toISOString()
        .slice(0, 10);
}

function parseDateKey(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
        return null;
    }

    const timestamp = Date.parse(`${value}T00:00:00Z`);

    return Number.isFinite(timestamp) ? timestamp : null;
}

function round(value, digits) {
    const factor = 10 ** digits;

    return Math.round(value * factor) / factor;
}

/**
 * Relatório de um período (datas "AAAA-MM-DD", inclusivas, no
 * horário de Brasília). Retorna { error } se o período for inválido.
 */
function buildReport(imei, from, to) {
    const fromMs = parseDateKey(from);
    const toMs = parseDateKey(to);

    if (fromMs === null || toMs === null) {
        return { error: "Datas inválidas. Use o formato AAAA-MM-DD." };
    }

    if (toMs < fromMs) {
        return { error: "A data final é anterior à inicial." };
    }

    if ((toMs - fromMs) / DAY_MS + 1 > MAX_REPORT_DAYS) {
        return { error: `Período máximo: ${MAX_REPORT_DAYS} dias.` };
    }

    const days = new Map();

    for (let ms = fromMs; ms <= toMs; ms += DAY_MS) {
        const date = new Date(ms).toISOString().slice(0, 10);

        days.set(date, {
            date,
            distanceKm: 0,
            movingSeconds: 0,
            maxSpeed: 0,
            routes: 0,
        });
    }

    const routes = readAll(imei)
        .filter((route) => days.has(localDateKey(route.startedAt)))
        .sort(
            (a, b) =>
                new Date(b.startedAt).getTime() -
                new Date(a.startedAt).getTime()
        );

    for (const route of routes) {
        const day = days.get(localDateKey(route.startedAt));

        day.distanceKm += route.distanceKm;
        day.movingSeconds += route.durationSeconds;
        day.maxSpeed = Math.max(day.maxSpeed, route.maxSpeed);
        day.routes += 1;
    }

    const dayList = [...days.values()].map((day) => ({
        ...day,
        distanceKm: round(day.distanceKm, 2),
    }));

    const totals = dayList.reduce(
        (acc, day) => ({
            distanceKm: acc.distanceKm + day.distanceKm,
            movingSeconds: acc.movingSeconds + day.movingSeconds,
            maxSpeed: Math.max(acc.maxSpeed, day.maxSpeed),
            routes: acc.routes + day.routes,
            activeDays: acc.activeDays + (day.routes > 0 ? 1 : 0),
        }),
        {
            distanceKm: 0,
            movingSeconds: 0,
            maxSpeed: 0,
            routes: 0,
            activeDays: 0,
        }
    );

    totals.distanceKm = round(totals.distanceKm, 2);

    return {
        imei,
        from,
        to,
        totals,
        days: dayList,
        routes,
    };
}

// ------------------------------------------------------------------
// HISTÓRICO POR DIA (tela Histórico do app, ver data/dayHistory.js)
// ------------------------------------------------------------------
//
// A rota entra no dia em que COMEÇOU (horário de Brasília).

/** Rotas finalizadas que começaram no dia (AAAA-MM-DD), mais recente primeiro. */
function routesOfDay(imei, day) {
    return readAll(imei)
        .filter((route) => localDateKey(route.startedAt) === day)
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
}

/** Dia (AAAA-MM-DD) -> quantidade de rotas, para um mês (AAAA-MM). */
function routeCountByDay(imei, month) {
    const counts = new Map();

    for (const route of readAll(imei)) {
        const day = localDateKey(route.startedAt);

        if (day && day.startsWith(`${month}-`)) {
            counts.set(day, (counts.get(day) || 0) + 1);
        }
    }

    return counts;
}

function findRoute(imei, routeId) {
    return readAll(imei).find((route) => route.id === routeId) || null;
}

/**
 * Apaga do histórico as rotas que começaram antes de `firstDay`
 * (AAAA-MM-DD). Regrava o arquivo inteiro (tmp + rename) só se houver
 * algo para apagar.
 */
function pruneBefore(firstDay) {
    let files;

    try {
        files = fs.readdirSync(HISTORY_DIR).filter((name) => name.endsWith(".jsonl"));
    } catch {
        return;
    }

    for (const name of files) {
        const imei = name.slice(0, -".jsonl".length);
        const routes = readAll(imei);
        const kept = routes.filter((route) => (localDateKey(route.startedAt) || "") >= firstDay);

        if (kept.length === routes.length) {
            continue;
        }

        try {
            const file = fileFor(imei);
            const tmp = `${file}.tmp`;

            fs.writeFileSync(tmp, kept.map((route) => JSON.stringify(route) + "\n").join(""), "utf8");
            fs.renameSync(tmp, file);

            knownIds.delete(imei);
        } catch (error) {
            console.error("[historyStore] Erro ao apagar rotas antigas:", error.message);
        }
    }
}

module.exports = {
    appendRoute,
    backfill,
    buildReport,
    routesOfDay,
    routeCountByDay,
    findRoute,
    pruneBefore,
    localDateKey,
};
