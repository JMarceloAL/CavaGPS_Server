// test/historicoDia.test.js
//
// Histórico por dia (tela Histórico do app): rotas, paradas e alertas de
// qualquer dia, sem limite de quantidade, todos os pontos de uma rota,
// os dias de um mês para o calendário e a limpeza de 1 ano.
//
// Tudo numa pasta temporária (GPS_DATA_DIR) e sem gravar o store.json:
// os dados reais podem estar em uso pelo servidor.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "gps-historico-"));

process.env.GPS_DATA_DIR = pasta;
process.env.API_KEY = "chave-de-teste";

const persistence = require("../data/persistence");
persistence.flush = () => {};
persistence.schedule = () => {};

const express = require("express");
const trackerStore = require("../data/trackerStore");
const positionStore = require("../data/positionStore");
const historyStore = require("../data/historyStore");
const dayHistory = require("../data/dayHistory");
const { chaveDoDia, DAY_MS } = require("../data/dailyLog");
const routes = require("../api/routes");

const IMEI = "0123456789012345";

let servidor;
let base;

test.before(async () => {
    const app = express();
    app.use("/api", routes);

    await new Promise((resolve) => {
        servidor = app.listen(0, "127.0.0.1", resolve);
    });

    base = `http://127.0.0.1:${servidor.address().port}`;

    // Cria o rastreador na memória (sem tocar no store.json).
    trackerStore.addStoppedLocation(IMEI, { latitude: -15.7939, longitude: -47.8828 }, "2026-10-21T15:00:00.000Z");
});

test.after(() => {
    servidor.closeAllConnections();
    servidor.close();
    fs.rmSync(pasta, { recursive: true, force: true });
});

async function api(rota) {
    const resposta = await fetch(base + rota, { headers: { "x-api-key": "chave-de-teste" } });
    return { status: resposta.status, dados: await resposta.json() };
}

function gps(ms, extra = {}) {
    const iso = new Date(ms).toISOString();

    return {
        latitude: -15.79 - (ms % 1000000) / 1e9,
        longitude: -47.88,
        velocidade: 40,
        curso: 90,
        satelites: 9,
        dataUTC: iso.slice(0, 19).replace("T", " "),
        ...extra,
    };
}

function rota(id, inicioISO, fimISO) {
    return {
        id,
        imei: IMEI,
        startedAt: inicioISO,
        finishedAt: fimISO,
        durationSeconds: (Date.parse(fimISO) - Date.parse(inicioISO)) / 1000,
        distanceKm: 3.2,
        maxSpeed: 55,
        startSource: "ALARM",
        startLocation: { latitude: -15.79, longitude: -47.88 },
        endLocation: { latitude: -15.80, longitude: -47.89 },
    };
}

// ------------------------------------------------------------------

test("o dia é o de Brasília: 23:30 de 19/10 não cai no dia 20", async () => {
    dayHistory.registrarAlerta({
        id: "evt-fuso",
        imei: IMEI,
        createdAt: "2026-10-20T02:30:00.000Z", // 23:30 de 19/10 em Brasília
        type: "SPEEDING",
        title: "Velocidade",
    });

    const dia19 = await api(`/api/tracker/${IMEI}/history/day/2026-10-19`);
    const dia20 = await api(`/api/tracker/${IMEI}/history/day/2026-10-20`);

    assert.equal(dia19.status, 200);
    assert.deepEqual(dia19.dados.events.map((e) => e.id), ["evt-fuso"]);
    assert.equal(dia20.dados.events.length, 0);
});

test("alertas: todos os do dia, sem o limite de 200, mais recente primeiro", async () => {
    for (let i = 0; i < 250; i++) {
        dayHistory.registrarAlerta({
            id: `evt-${i}`,
            imei: IMEI,
            createdAt: new Date(Date.parse("2026-10-22T12:00:00Z") + i * 60000).toISOString(),
            type: "ALARM",
            title: `Alarme ${i}`,
        });
    }

    const { dados } = await api(`/api/tracker/${IMEI}/history/day/2026-10-22`);

    assert.equal(dados.events.length, 250);
    assert.equal(dados.events[0].id, "evt-249");
    assert.equal(dados.events.at(-1).id, "evt-0");
});

test("trackerStore grava cada alerta e cada parada no dia, mesmo repetindo o lugar", async () => {
    trackerStore.addEvent(IMEI, { type: "POWER_CUT", title: "Corte de energia", message: "teste" });

    const hoje = chaveDoDia(Date.now());
    const { dados: diaHoje } = await api(`/api/tracker/${IMEI}/history/day/${hoje}`);

    assert.ok(diaHoje.events.some((e) => e.type === "POWER_CUT"));

    // Duas paradas no mesmo lugar no dia 23: a lista curta junta, o dia guarda as duas.
    const lugar = { latitude: -15.70, longitude: -47.90 };

    trackerStore.addStoppedLocation(IMEI, lugar, "2026-10-23T13:00:00.000Z");
    trackerStore.addStoppedLocation(IMEI, lugar, "2026-10-23T18:00:00.000Z");

    const { dados } = await api(`/api/tracker/${IMEI}/history/day/2026-10-23`);

    assert.equal(dados.locations.length, 2);
    assert.equal(dados.locations[0].stoppedAt, "2026-10-23T18:00:00.000Z");
});

test("rotas do dia vêm do histórico; sem arquivo de paradas, as paradas saem do fim das rotas", async () => {
    historyStore.appendRoute(rota("r-manha", "2026-10-15T11:00:00.000Z", "2026-10-15T11:30:00.000Z"));
    historyStore.appendRoute(rota("r-tarde", "2026-10-15T19:00:00.000Z", "2026-10-15T19:45:00.000Z"));
    historyStore.appendRoute(rota("r-outro-dia", "2026-10-16T12:00:00.000Z", "2026-10-16T12:10:00.000Z"));

    const { status, dados } = await api(`/api/tracker/${IMEI}/history/day/2026-10-15`);

    assert.equal(status, 200);
    assert.deepEqual(dados.routes.map((r) => r.id), ["r-tarde", "r-manha"]);
    assert.deepEqual(dados.locations.map((l) => l.id), ["r-tarde-fim", "r-manha-fim"]);
    assert.equal(dados.locations[0].stoppedAt, "2026-10-15T19:45:00.000Z");
});

test("rota com TODOS os pontos (mais de 1000), inclusive passando da meia-noite", async () => {
    // 23:50 de 19/10 até 00:20 de 20/10 em Brasília.
    const inicio = Date.parse("2026-10-20T02:50:00.000Z");
    const fim = Date.parse("2026-10-20T03:20:00.000Z");

    for (let ms = inicio; ms <= fim; ms += 1000) {
        positionStore.registrar(IMEI, gps(ms));
    }

    // Fora do intervalo da rota: não pode entrar.
    positionStore.registrar(IMEI, gps(fim + 60000));

    historyStore.appendRoute(rota("r-longa", new Date(inicio).toISOString(), new Date(fim).toISOString()));

    const { status, dados } = await api(`/api/tracker/${IMEI}/history/routes/r-longa`);

    assert.equal(status, 200);
    assert.equal(dados.points.length, 1801);
    assert.equal(dados.points[0].timestamp, new Date(inicio).toISOString());
    assert.equal(dados.points.at(-1).timestamp, new Date(fim).toISOString());
    assert.equal(dados.points[0].data, "2026-10-19 23:50:00");
    assert.equal(dados.distanceKm, 3.2);

    const dia19 = await api(`/api/tracker/${IMEI}/history/day/2026-10-19`);

    assert.ok(dia19.dados.routes.some((r) => r.id === "r-longa"), "rota fica no dia em que começou");

    assert.equal((await api(`/api/tracker/${IMEI}/history/routes/nao-existe`)).status, 404);
});

test("calendário: dias do mês com rotas, alertas e posições", async () => {
    const { status, dados } = await api(`/api/tracker/${IMEI}/history/days?month=2026-10`);

    assert.equal(status, 200);

    const porDia = Object.fromEntries(dados.days.map((d) => [d.date, d]));

    assert.deepEqual(porDia["2026-10-15"], { date: "2026-10-15", routes: 2, events: false, positions: false });
    assert.equal(porDia["2026-10-19"].events, true);
    assert.equal(porDia["2026-10-19"].positions, true);
    assert.equal(porDia["2026-10-22"].events, true);
    assert.ok(porDia["2026-10-23"], "dia só com paradas também aparece");
    assert.ok(!dados.days.some((d) => !d.date.startsWith("2026-10-")));
});

test("datas inválidas e rastreador desconhecido", async () => {
    assert.equal((await api(`/api/tracker/${IMEI}/history/day/20-10-2026`)).status, 400);
    assert.equal((await api(`/api/tracker/${IMEI}/history/days?month=10-2026`)).status, 400);
    assert.equal((await api("/api/tracker/999/history/day/2026-10-20")).status, 404);
});

test("migração: os alertas que já estavam no store.json entram uma vez só", async () => {
    const outro = "0999999999999999";
    const eventos = [
        { id: "m-2", imei: outro, createdAt: "2026-10-18T15:00:00.000Z", type: "ALARM" },
        { id: "m-1", imei: outro, createdAt: "2026-10-18T14:00:00.000Z", type: "ALARM" },
    ];

    dayHistory.migrarAlertas(outro, eventos);
    dayHistory.migrarAlertas(outro, [{ id: "m-3", imei: outro, createdAt: "2026-10-18T16:00:00.000Z" }]);

    trackerStore.addStoppedLocation(outro, { latitude: -15.7, longitude: -47.8 }, "2026-10-18T10:00:00.000Z");

    const { dados } = await api(`/api/tracker/${outro}/history/day/2026-10-18`);

    assert.deepEqual(dados.events.map((e) => e.id), ["m-2", "m-1"]);
});

test("limpeza: apaga o que passou de 1 ano e mantém o resto", async () => {
    const antigo = Date.now() - 400 * DAY_MS;
    const recente = Date.now() - 2 * DAY_MS;

    dayHistory.registrarAlerta({ id: "velho", imei: IMEI, createdAt: new Date(antigo).toISOString() });
    dayHistory.registrarAlerta({ id: "novo", imei: IMEI, createdAt: new Date(recente).toISOString() });
    historyStore.appendRoute(rota("r-velha", new Date(antigo).toISOString(), new Date(antigo + 600000).toISOString()));

    // Garante que o que estava no buffer foi para o disco antes de limpar.
    await api(`/api/tracker/${IMEI}/history/day/${chaveDoDia(antigo)}`);

    await dayHistory.limparAntigos();

    const velho = await api(`/api/tracker/${IMEI}/history/day/${chaveDoDia(antigo)}`);
    const novo = await api(`/api/tracker/${IMEI}/history/day/${chaveDoDia(recente)}`);

    assert.equal(velho.dados.events.length, 0);
    assert.equal(velho.dados.routes.length, 0);
    assert.deepEqual(novo.dados.events.map((e) => e.id), ["novo"]);
    assert.ok(historyStore.findRoute(IMEI, "r-manha"), "rotas de dentro do ano continuam");
});
