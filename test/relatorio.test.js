// test/relatorio.test.js
//
// Relatório completo (data/reportBuilder.js): médias, destaques, períodos
// do dia, dias da semana, alertas por tipo, paradas e locais, primeira
// saída/última chegada e comparação com o período anterior.
//
// Numa pasta temporária (GPS_DATA_DIR): nada toca nos dados reais.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-relatorio-"));

process.env.GPS_DATA_DIR = pasta;

const historyStore = require("../data/historyStore");
const dayHistory = require("../data/dayHistory");
const { buildFullReport } = require("../data/reportBuilder");

const IMEI = "0123456789012345";

const CASA = { latitude: -15.7939, longitude: -47.8828 };
const TRABALHO = { latitude: -15.8200, longitude: -47.9200 };

/** Horário de Brasília "AAAA-MM-DD HH:mm" -> ISO UTC. */
function br(dataHora) {
    return new Date(Date.parse(`${dataHora.replace(" ", "T")}:00-03:00`)).toISOString();
}

function rota(id, inicio, fim, km, maxSpeed, de, para) {
    historyStore.appendRoute({
        id,
        imei: IMEI,
        startedAt: br(inicio),
        finishedAt: br(fim),
        durationSeconds: (Date.parse(br(fim)) - Date.parse(br(inicio))) / 1000,
        distanceKm: km,
        maxSpeed,
        startSource: "ALARM",
        startLocation: de,
        endLocation: para,
    });
}

test.before(() => {
    // Segunda 19/10: casa -> trabalho de manhã, trabalho -> casa no fim da tarde.
    rota("r1", "2026-10-19 07:00", "2026-10-19 07:30", 12, 60, CASA, TRABALHO);
    rota("r2", "2026-10-19 18:00", "2026-10-19 18:40", 13, 70, TRABALHO, CASA);
    // Terça 20/10: das 11h às 13h (metade manhã, metade tarde), volta para casa.
    rota("r3", "2026-10-20 11:00", "2026-10-20 13:00", 40, 95, CASA, CASA);
    // Período anterior (12/10 a 18/10): uma rota só.
    rota("r-antes", "2026-10-14 09:00", "2026-10-14 09:20", 8, 50, CASA, CASA);

    for (const [id, quando, type] of [
        ["a1", "2026-10-19 07:10", "SPEEDING"],
        ["a2", "2026-10-19 18:10", "SPEEDING"],
        ["a3", "2026-10-20 12:00", "GEOFENCE_EXIT"],
        ["a-antes", "2026-10-14 09:05", "SPEEDING"],
    ]) {
        dayHistory.registrarAlerta({ id, imei: IMEI, createdAt: br(quando), type, title: type });
    }
});

test.after(() => {
    fs.rmSync(pasta, { recursive: true, force: true });
});

test("totais, médias e destaques", async () => {
    const r = await buildFullReport(IMEI, "2026-10-19", "2026-10-25");

    assert.equal(r.totals.distanceKm, 65);
    assert.equal(r.totals.routes, 3);
    assert.equal(r.totals.activeDays, 2);
    assert.equal(r.totals.events, 3);

    assert.equal(r.averages.kmPerActiveDay, 32.5);
    assert.equal(r.averages.avgRouteKm, 21.67);
    // 65 km em 3h10 de movimento.
    assert.equal(r.averages.avgSpeedKmh, 20.5);

    assert.equal(r.highlights.longestRoute.id, "r3");
    assert.equal(r.highlights.longestDurationRoute.id, "r3");
});

test("primeira saída, última chegada e alertas de cada dia", async () => {
    const r = await buildFullReport(IMEI, "2026-10-19", "2026-10-25");
    const dia19 = r.days.find((d) => d.date === "2026-10-19");
    const dia21 = r.days.find((d) => d.date === "2026-10-21");

    assert.equal(dia19.firstDepartureAt, br("2026-10-19 07:00"));
    assert.equal(dia19.lastArrivalAt, br("2026-10-19 18:40"));
    assert.equal(dia19.events, 2);
    assert.equal(dia21.firstDepartureAt, null);
    assert.equal(dia21.events, 0);
});

test("períodos do dia: rota das 11h às 13h conta metade na manhã e metade na tarde", async () => {
    const r = await buildFullReport(IMEI, "2026-10-20", "2026-10-20");
    const porPeriodo = Object.fromEntries(r.dayParts.map((p) => [p.key, p]));

    assert.equal(porPeriodo.manha.distanceKm, 20);
    assert.equal(porPeriodo.tarde.distanceKm, 20);
    assert.equal(porPeriodo.manha.movingSeconds, 3600);
    assert.equal(porPeriodo.manha.routes, 1);
    assert.equal(porPeriodo.tarde.routes, 0);
    assert.equal(porPeriodo.madrugada.distanceKm, 0);
});

test("dias da semana", async () => {
    const r = await buildFullReport(IMEI, "2026-10-19", "2026-10-25");

    assert.equal(r.weekdays[1].distanceKm, 25); // segunda
    assert.equal(r.weekdays[1].routes, 2);
    assert.equal(r.weekdays[2].distanceKm, 40); // terça
    assert.equal(r.weekdays[0].routes, 0);
});

test("alertas por tipo, mais frequente primeiro", async () => {
    const r = await buildFullReport(IMEI, "2026-10-19", "2026-10-25");

    assert.deepEqual(
        r.events.byType.map((e) => [e.type, e.count]),
        [["SPEEDING", 2], ["GEOFENCE_EXIT", 1]]
    );
});

test("paradas: do fim de uma rota ao começo da seguinte, e os locais onde mais parou", async () => {
    const r = await buildFullReport(IMEI, "2026-10-19", "2026-10-20");

    // Trabalho 07:30-18:00, casa 18:40-11:00 (dia 20), casa 13:00-fim do dia 20.
    assert.equal(r.stops.count, 3);
    assert.equal(r.stops.longest.seconds, (16 * 60 + 20) * 60);

    const [primeiro] = r.stops.places;

    assert.equal(primeiro.latitude, CASA.latitude);
    assert.equal(primeiro.count, 2);
    assert.equal(r.stops.places.length, 2);
    assert.equal(
        r.stops.stoppedSeconds,
        (10 * 60 + 30) * 60 + (16 * 60 + 20) * 60 + 11 * 60 * 60
    );
});

test("comparação com o período anterior de mesmo tamanho", async () => {
    const r = await buildFullReport(IMEI, "2026-10-19", "2026-10-25");

    assert.equal(r.previous.from, "2026-10-12");
    assert.equal(r.previous.to, "2026-10-18");
    assert.equal(r.previous.totals.distanceKm, 8);
    assert.equal(r.previous.totals.routes, 1);
    assert.equal(r.previous.totals.events, 1);
});

test("período inválido continua com erro", async () => {
    assert.ok((await buildFullReport(IMEI, "2026-10-25", "2026-10-19")).error);
    assert.ok((await buildFullReport(IMEI, "ontem", "hoje")).error);
});
