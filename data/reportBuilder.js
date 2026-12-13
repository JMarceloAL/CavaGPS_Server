// data/reportBuilder.js
//
// Relatório completo de um período (tela Relatórios do app). Parte do
// relatório básico do historyStore (km, tempo em movimento e rotas por
// dia) e acrescenta:
//
//   averages    médias: km por dia de uso, velocidade média, rota média
//   highlights  maior rota (km) e rota mais demorada
//   days[]      + primeira saída, última chegada e alertas de cada dia
//   dayParts    km e tempo por período do dia (madrugada, manhã, tarde, noite)
//   weekdays    km, tempo e rotas por dia da semana (0 = domingo)
//   events      alertas do período: total e por tipo
//   stops       paradas (do fim de uma rota ao começo da seguinte), tempo
//               parado e os locais onde mais parou
//   previous    totais do período anterior de mesmo tamanho, para comparar
//
// Tudo no horário de Brasília. Só ACRESCENTA campos ao relatório básico:
// o app antigo continua lendo o que já lia.

const historyStore = require("./historyStore");
const dayHistory = require("./dayHistory");
const { DAY_MS } = require("./dailyLog");

const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const DAY_PARTS = [
    { key: "madrugada", label: "Madrugada", startHour: 0, endHour: 6 },
    { key: "manha", label: "Manhã", startHour: 6, endHour: 12 },
    { key: "tarde", label: "Tarde", startHour: 12, endHour: 18 },
    { key: "noite", label: "Noite", startHour: 18, endHour: 24 },
];

// Paradas a menos disso uma da outra contam como o mesmo lugar.
const PLACE_RADIUS_KM = 0.15;
const MAX_PLACES = 5;

function round(value, digits = 2) {
    const factor = 10 ** digits;

    return Math.round((Number(value) || 0) * factor) / factor;
}

function toRadians(value) {
    return (value * Math.PI) / 180;
}

function distanceKm(a, b) {
    const dLat = toRadians(b.latitude - a.latitude);
    const dLon = toRadians(b.longitude - a.longitude);

    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRadians(a.latitude)) * Math.cos(toRadians(b.latitude)) * Math.sin(dLon / 2) ** 2;

    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function shiftDayKey(dayKey, delta) {
    return new Date(Date.parse(`${dayKey}T12:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

/** Início (ms) de um dia de Brasília. */
function startOfDayMs(dayKey) {
    return Date.parse(`${dayKey}T00:00:00Z`) - BRASILIA_OFFSET_MS;
}

function weekdayOf(dayKey) {
    return new Date(`${dayKey}T12:00:00Z`).getUTCDay();
}

function pickRoute(route) {
    if (!route) {
        return null;
    }

    return {
        id: route.id,
        startedAt: route.startedAt,
        finishedAt: route.finishedAt,
        distanceKm: round(route.distanceKm),
        durationSeconds: Number(route.durationSeconds) || 0,
        maxSpeed: Number(route.maxSpeed) || 0,
    };
}

function maxBy(list, field) {
    return list.reduce((best, item) => (!best || item[field] > best[field] ? item : best), null);
}

/**
 * Reparte o tempo e a distância de cada rota pelos períodos do dia (uma
 * rota das 11h às 13h conta metade na manhã e metade na tarde). A rota
 * conta como uma no período em que começou.
 */
function buildDayParts(routes) {
    const parts = DAY_PARTS.map((part) => ({
        key: part.key,
        label: part.label,
        distanceKm: 0,
        movingSeconds: 0,
        routes: 0,
    }));

    const partIndexAt = (ms) => {
        const hour = new Date(ms + BRASILIA_OFFSET_MS).getUTCHours();
        return DAY_PARTS.findIndex((part) => hour >= part.startHour && hour < part.endHour);
    };

    for (const route of routes) {
        const start = Date.parse(route.startedAt);
        const end = Date.parse(route.finishedAt);

        if (!Number.isFinite(start)) {
            continue;
        }

        parts[partIndexAt(start)].routes += 1;

        if (!Number.isFinite(end) || end <= start) {
            parts[partIndexAt(start)].distanceKm += Number(route.distanceKm) || 0;
            continue;
        }

        const total = end - start;

        for (let t = start; t < end; ) {
            const index = partIndexAt(t);
            const local = t + BRASILIA_OFFSET_MS;
            const midnight = local - (((local % DAY_MS) + DAY_MS) % DAY_MS);
            const partEnd = midnight + DAY_PARTS[index].endHour * HOUR_MS - BRASILIA_OFFSET_MS;
            const next = Math.min(partEnd, end);

            parts[index].movingSeconds += (next - t) / 1000;
            parts[index].distanceKm += ((Number(route.distanceKm) || 0) * (next - t)) / total;

            t = next;
        }
    }

    return parts.map((part) => ({
        ...part,
        distanceKm: round(part.distanceKm),
        movingSeconds: Math.round(part.movingSeconds),
    }));
}

function buildWeekdays(routes) {
    const days = Array.from({ length: 7 }, (_, weekday) => ({
        weekday,
        distanceKm: 0,
        movingSeconds: 0,
        routes: 0,
    }));

    for (const route of routes) {
        const day = historyStore.localDateKey(route.startedAt);

        if (!day) {
            continue;
        }

        const item = days[weekdayOf(day)];

        item.distanceKm += Number(route.distanceKm) || 0;
        item.movingSeconds += Number(route.durationSeconds) || 0;
        item.routes += 1;
    }

    return days.map((item) => ({ ...item, distanceKm: round(item.distanceKm) }));
}

/**
 * Paradas a partir da sequência de rotas: do fim de uma rota (onde o
 * veículo parou) até o começo da seguinte. A última vai até o fim do
 * período (ou até agora).
 */
function buildStops(routesAsc, periodEndMs) {
    const stops = [];

    routesAsc.forEach((route, index) => {
        if (!route.finishedAt || !route.endLocation) {
            return;
        }

        const start = Date.parse(route.finishedAt);
        const next = routesAsc[index + 1];
        const end = next ? Date.parse(next.startedAt) : periodEndMs;

        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
            return;
        }

        stops.push({
            latitude: route.endLocation.latitude,
            longitude: route.endLocation.longitude,
            startedAt: route.finishedAt,
            endedAt: new Date(end).toISOString(),
            seconds: Math.round((end - start) / 1000),
        });
    });

    const places = [];

    for (const stop of stops) {
        const place = places.find((item) => distanceKm(item, stop) <= PLACE_RADIUS_KM);

        if (place) {
            place.count += 1;
            place.stoppedSeconds += stop.seconds;
            place.lastAt = stop.startedAt > place.lastAt ? stop.startedAt : place.lastAt;
        } else {
            places.push({
                latitude: stop.latitude,
                longitude: stop.longitude,
                count: 1,
                stoppedSeconds: stop.seconds,
                lastAt: stop.startedAt,
            });
        }
    }

    return {
        count: stops.length,
        stoppedSeconds: stops.reduce((sum, stop) => sum + stop.seconds, 0),
        longest: maxBy(stops, "seconds"),
        places: places.sort((a, b) => b.stoppedSeconds - a.stoppedSeconds).slice(0, MAX_PLACES),
    };
}

function buildEvents(alertsByDay) {
    const byType = new Map();
    let total = 0;

    for (const events of alertsByDay.values()) {
        for (const event of events) {
            total += 1;

            const item = byType.get(event.type) || { type: event.type, title: event.title || event.type, count: 0 };

            item.count += 1;
            byType.set(event.type, item);
        }
    }

    return {
        total,
        byType: [...byType.values()].sort((a, b) => b.count - a.count),
    };
}

/**
 * Relatório completo (datas "AAAA-MM-DD", inclusivas, Brasília).
 * Devolve { error } se o período for inválido, como o buildReport.
 */
async function buildFullReport(imei, from, to) {
    const base = historyStore.buildReport(imei, from, to);

    if (base.error) {
        return base;
    }

    // O relatório básico traz as rotas da mais recente para a mais antiga.
    const routesAsc = [...base.routes].reverse();
    const routesByDay = new Map();

    for (const route of routesAsc) {
        const day = historyStore.localDateKey(route.startedAt);

        if (!routesByDay.has(day)) {
            routesByDay.set(day, []);
        }

        routesByDay.get(day).push(route);
    }

    const alertsByDay = await dayHistory.alertasDosDias(imei, base.days.map((day) => day.date));

    const days = base.days.map((day) => {
        const routes = routesByDay.get(day.date) || [];
        const finished = routes.filter((route) => route.finishedAt);

        return {
            ...day,
            firstDepartureAt: routes[0]?.startedAt ?? null,
            lastArrivalAt: finished.length ? finished[finished.length - 1].finishedAt : null,
            events: (alertsByDay.get(day.date) || []).length,
        };
    });

    const events = buildEvents(alertsByDay);
    const { totals } = base;

    const averages = {
        kmPerActiveDay: totals.activeDays ? round(totals.distanceKm / totals.activeDays) : 0,
        avgSpeedKmh: totals.movingSeconds ? round(totals.distanceKm / (totals.movingSeconds / 3600), 1) : 0,
        avgRouteKm: totals.routes ? round(totals.distanceKm / totals.routes) : 0,
        avgRouteSeconds: totals.routes ? Math.round(totals.movingSeconds / totals.routes) : 0,
    };

    const periodEndMs = Math.min(Date.now(), startOfDayMs(shiftDayKey(to, 1)));

    // Período anterior de mesmo tamanho, logo antes do escolhido.
    const length = base.days.length;
    const previousTo = shiftDayKey(from, -1);
    const previousFrom = shiftDayKey(from, -length);
    const previousBase = historyStore.buildReport(imei, previousFrom, previousTo);

    const previousDays = Array.from({ length }, (_, index) => shiftDayKey(previousFrom, index));
    const previousEvents = buildEvents(await dayHistory.alertasDosDias(imei, previousDays));

    return {
        ...base,
        days,
        totals: { ...totals, events: events.total },
        averages,
        highlights: {
            longestRoute: pickRoute(maxBy(routesAsc, "distanceKm")),
            longestDurationRoute: pickRoute(maxBy(routesAsc, "durationSeconds")),
        },
        dayParts: buildDayParts(routesAsc),
        weekdays: buildWeekdays(routesAsc),
        events,
        stops: buildStops(routesAsc, periodEndMs),
        previous: previousBase.error
            ? null
            : {
                from: previousFrom,
                to: previousTo,
                totals: { ...previousBase.totals, events: previousEvents.total },
            },
    };
}

module.exports = { buildFullReport };
