// data/dayHistory.js
//
// Histórico POR DIA da tela Histórico do app: tudo o que aconteceu num
// dia escolhido no calendário, sem limite de quantidade, guardado por
// RETENCAO_DIAS (padrão 366, ver data/dailyLog.js).
//
//   rotas     data/history/<imei>.jsonl          resumo de todas (historyStore)
//   pontos    data/positions/<imei>/<dia>.jsonl  trajeto completo (positionStore)
//   alertas   data/events/<imei>/<dia>.jsonl
//   paradas   data/stops/<imei>/<dia>.jsonl
//
// O store.json continua só com o estado atual e as listas curtas de
// "mais recentes" (10 rotas, 10 paradas, 200 alertas) das rotas antigas
// da API, que o app já instalado ainda usa.

const path = require("path");

const historyStore = require("./historyStore");
const positionStore = require("./positionStore");

const {
    criarDiario,
    primeiroDiaGuardado,
    DIA_VALIDO,
    MES_VALIDO,
    DAY_MS,
} = require("./dailyLog");

const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000;

// GPS_DATA_DIR só existe para os testes não tocarem nos dados reais.
const PASTA_DADOS = process.env.GPS_DATA_DIR || __dirname;

const alertasDoDia = criarDiario("alertas", path.join(PASTA_DADOS, "events"));
const paradasDoDia = criarDiario("paradas", path.join(PASTA_DADOS, "stops"));

// ------------------------------------------------------------------
// GRAVAÇÃO (chamada pelo trackerStore)
// ------------------------------------------------------------------

function registrarAlerta(evento) {
    alertasDoDia.registrar(evento?.imei, evento?.createdAt, evento);
}

function registrarParada(parada) {
    paradasDoDia.registrar(parada?.imei, parada?.stoppedAt, parada);
}

/**
 * Antes deste recurso, os alertas só existiam no store.json (os 200
 * últimos): copia uma vez para os arquivos por dia.
 */
function migrarAlertas(imei, eventos) {
    if (!Array.isArray(eventos) || !eventos.length || alertasDoDia.temRegistros(imei)) {
        return;
    }

    // No store.json o mais recente vem primeiro; no arquivo, em ordem.
    for (const evento of [...eventos].reverse()) {
        registrarAlerta({ ...evento, imei: evento.imei || imei });
    }
}

// ------------------------------------------------------------------
// LEITURA
// ------------------------------------------------------------------

function maisRecentePrimeiro(lista, campo) {
    return [...lista].sort((a, b) => String(b[campo] || "").localeCompare(String(a[campo] || "")));
}

/**
 * Dias de antes deste recurso não têm arquivo de paradas: usa o fim de
 * cada rota do dia (onde o veículo parou).
 */
function paradasDasRotas(rotas) {
    return rotas
        .filter((rota) => rota.finishedAt && rota.endLocation)
        .map((rota) => ({
            id: `${rota.id}-fim`,
            imei: rota.imei,
            latitude: rota.endLocation.latitude,
            longitude: rota.endLocation.longitude,
            stoppedAt: rota.finishedAt,
        }));
}

/**
 * Rotas, paradas e alertas de um dia (AAAA-MM-DD, Brasília), mais
 * recente primeiro. `rotaEmAndamento`: resumo da rota atual (fica no
 * dia em que começou).
 */
async function lerDia(imei, dia, { rotaEmAndamento = null } = {}) {
    if (!DIA_VALIDO.test(String(dia))) {
        return { error: "Data inválida. Use o formato AAAA-MM-DD." };
    }

    const rotas = historyStore.routesOfDay(imei, dia);

    if (
        rotaEmAndamento &&
        historyStore.localDateKey(rotaEmAndamento.startedAt) === dia &&
        !rotas.some((rota) => rota.id === rotaEmAndamento.id)
    ) {
        rotas.unshift(rotaEmAndamento);
    }

    const [alertas, paradas] = await Promise.all([
        alertasDoDia.lerDia(imei, dia),
        paradasDoDia.lerDia(imei, dia),
    ]);

    return {
        value: {
            imei,
            date: dia,
            routes: rotas,
            locations: maisRecentePrimeiro(paradas ?? paradasDasRotas(rotas), "stoppedAt"),
            events: maisRecentePrimeiro(alertas ?? [], "createdAt"),
        },
    };
}

/** Alertas de vários dias (AAAA-MM-DD): dia -> lista (vazia se não houver). */
async function alertasDosDias(imei, dias) {
    const porDia = new Map();

    for (const dia of dias) {
        porDia.set(dia, (await alertasDoDia.lerDia(imei, dia)) ?? []);
    }

    return porDia;
}

/** Horário local (Brasília) no formato "AAAA-MM-DD HH:mm:ss", como o `data` do GPS. */
function horarioLocal(iso) {
    return new Date(Date.parse(iso) + BRASILIA_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

/**
 * Todos os pontos de uma rota (trajeto completo das posições gravadas),
 * no formato dos pontos de /routes/:routeId.
 */
async function pontosDaRota(imei, rota) {
    const inicio = Date.parse(rota.startedAt);
    const fim = rota.finishedAt ? Date.parse(rota.finishedAt) : Date.now();

    const pontos = await positionStore.lerIntervalo(imei, inicio, fim);

    return pontos.map((ponto) => ({
        latitude: ponto.latitude,
        longitude: ponto.longitude,
        velocidade: ponto.velocidade,
        curso: ponto.curso,
        satelites: ponto.satelites,
        gpsValido: true,
        data: horarioLocal(ponto.timestamp),
        dataUTC: ponto.dataUTC,
        timestamp: ponto.timestamp,
        atrasado: ponto.atrasado,
    }));
}

/**
 * Dias de um mês (AAAA-MM) com algum dado, para marcar o calendário:
 * [{ date, routes, events, positions }].
 */
async function diasDoMes(imei, mes) {
    if (!MES_VALIDO.test(String(mes))) {
        return { error: "Mês inválido. Use o formato AAAA-MM." };
    }

    const [posicoes, alertas, paradas] = await Promise.all([
        positionStore.diasDoMes(imei, mes),
        alertasDoDia.diasDoMes(imei, mes),
        paradasDoDia.diasDoMes(imei, mes),
    ]);

    const rotas = historyStore.routeCountByDay(imei, mes);

    const dias = new Set([...posicoes, ...alertas, ...paradas, ...rotas.keys()]);

    return {
        value: {
            imei,
            month: mes,
            days: [...dias].sort().map((date) => ({
                date,
                routes: rotas.get(date) || 0,
                events: alertas.includes(date),
                positions: posicoes.includes(date),
            })),
        },
    };
}

// ------------------------------------------------------------------
// LIMPEZA (1 vez por dia)
// ------------------------------------------------------------------

async function limparAntigos() {
    const primeiroDia = primeiroDiaGuardado();

    await alertasDoDia.limparAntigos(primeiroDia);
    await paradasDoDia.limparAntigos(primeiroDia);

    historyStore.pruneBefore(primeiroDia);
}

function iniciarLimpeza() {
    limparAntigos();

    setInterval(limparAntigos, DAY_MS).unref?.();
}

module.exports = {
    registrarAlerta,
    registrarParada,
    migrarAlertas,
    lerDia,
    alertasDosDias,
    pontosDaRota,
    diasDoMes,
    limparAntigos,
    iniciarLimpeza,
};
