// data/positionStore.js
//
// Histórico COMPLETO de posições, para refazer o trajeto de qualquer
// dia. O store.json guarda só as 10 últimas rotas; aqui fica cada ponto
// GPS válido recebido — inclusive os atrasados (buffer do rastreador ao
// voltar o sinal), que não vão para o tempo real mas fecham os buracos
// do trajeto.
//
//   data/positions/<imei>/<AAAA-MM-DD>.jsonl   (dia do PONTO, Brasília)
//
// Uma posição por linha, com nomes curtos pra economizar disco:
//
//   { t: ISO UTC, lat, lon, v: km/h, c: curso, sat, atr?: true }
//
// Com um ponto a cada ~10 s andando, dá ~1 MB por dia de uso. Guarda os
// mesmos RETENCAO_DIAS (padrão 366) do resto do histórico por dia;
// POSICOES_DIAS=N, se definido, vale só para as posições (0 = nunca
// apaga).
//
// Os pontos das rotas na tela Histórico saem daqui (lerIntervalo): é o
// trajeto completo, já sem os saltos impossíveis do GPS.

const fs = require("fs");
const path = require("path");

const { criarAppender } = require("./appendBuffer");
const { RETENCAO_DIAS: RETENCAO_PADRAO, MES_VALIDO, primeiroDiaGuardado } = require("./dailyLog");

// GPS_DATA_DIR só existe para os testes não tocarem nos dados reais.
const POSITIONS_DIR = path.join(process.env.GPS_DATA_DIR || __dirname, "positions");

const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const RETENCAO_DIAS =
    process.env.POSICOES_DIAS === undefined
        ? RETENCAO_PADRAO
        : Math.max(0, parseInt(process.env.POSICOES_DIAS, 10) || 0);

// Só proteção: um ponto a cada 5 s o dia inteiro em movimento dá 17.280.
const MAX_PONTOS_RESPOSTA = 100000;

const appender = criarAppender("positionStore");

function pastaDo(imei) {
    return path.join(POSITIONS_DIR, String(imei).replace(/[^0-9A-Za-z]/g, ""));
}

function chaveDoDia(ms) {
    return new Date(ms + BRASILIA_OFFSET_MS).toISOString().slice(0, 10);
}

/** "AAAA-MM-DD HH:mm:ss" (UTC, como o parser entrega) -> ms */
function tempoDoGps(gps) {
    if (!gps?.dataUTC) {
        return NaN;
    }

    return Date.parse(`${gps.dataUTC.replace(" ", "T")}Z`);
}

/**
 * Grava uma posição. Só posições com horário válido (o dia do arquivo é
 * o dia do ponto, não o de chegada).
 */
function registrar(imei, gps, { atrasado = false } = {}) {
    const ms = tempoDoGps(gps);

    if (!imei || !Number.isFinite(ms)) {
        return;
    }

    const linha = {
        t: new Date(ms).toISOString(),
        lat: gps.latitude,
        lon: gps.longitude,
        v: gps.velocidade,
        c: gps.curso,
        sat: gps.satelites,
    };

    if (atrasado) {
        linha.atr = true;
    }

    appender.adicionar(
        path.join(pastaDo(imei), `${chaveDoDia(ms)}.jsonl`),
        JSON.stringify(linha)
    );
}

/**
 * Posições de um dia (AAAA-MM-DD, Brasília), em ordem de horário e sem
 * repetidos. Formato de saída igual ao `gps` do resto da API.
 */
async function lerDia(imei, dia) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia))) {
        return { error: "Data inválida. Use o formato AAAA-MM-DD." };
    }

    await appender.flush();

    let conteudo;

    try {
        conteudo = await fs.promises.readFile(
            path.join(pastaDo(imei), `${dia}.jsonl`),
            "utf8"
        );
    } catch {
        return { value: [] };
    }

    const porHorario = new Map();

    for (const linha of conteudo.split("\n")) {
        if (!linha.trim()) {
            continue;
        }

        try {
            const ponto = JSON.parse(linha);

            porHorario.set(ponto.t, ponto);
        } catch {
            // Linha corrompida (queda de energia no meio da escrita).
        }
    }

    const pontos = [...porHorario.values()]
        .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
        .slice(0, MAX_PONTOS_RESPOSTA)
        .map((ponto) => ({
            latitude: ponto.lat,
            longitude: ponto.lon,
            velocidade: ponto.v,
            curso: ponto.c,
            satelites: ponto.sat,
            dataUTC: ponto.t.slice(0, 19).replace("T", " "),
            timestamp: ponto.t,
            atrasado: ponto.atr === true,
        }));

    return { value: pontos };
}

/**
 * Posições entre dois instantes (ms), que podem cair em dias
 * diferentes (rota que passa da meia-noite). Mesmo formato de lerDia.
 */
async function lerIntervalo(imei, inicioMs, fimMs) {
    if (!Number.isFinite(inicioMs) || !Number.isFinite(fimMs) || fimMs < inicioMs) {
        return [];
    }

    const pontos = [];

    for (
        let dia = chaveDoDia(inicioMs), ms = inicioMs;
        dia <= chaveDoDia(fimMs);
        ms += DAY_MS, dia = chaveDoDia(ms)
    ) {
        const resultado = await lerDia(imei, dia);

        for (const ponto of resultado.value || []) {
            const t = Date.parse(ponto.timestamp);

            if (t >= inicioMs && t <= fimMs) {
                pontos.push(ponto);
            }
        }
    }

    return pontos;
}

/** Dias (AAAA-MM-DD) de um mês (AAAA-MM) com posições gravadas. */
async function diasDoMes(imei, mes) {
    if (!MES_VALIDO.test(String(mes))) {
        return [];
    }

    await appender.flush();

    try {
        return (await fs.promises.readdir(pastaDo(imei)))
            .filter((arquivo) => arquivo.startsWith(`${mes}-`) && arquivo.endsWith(".jsonl"))
            .map((arquivo) => arquivo.slice(0, 10))
            .sort();
    } catch {
        return [];
    }
}

async function limparAntigos() {
    if (!RETENCAO_DIAS) {
        return;
    }

    const limite = primeiroDiaGuardado(Date.now(), RETENCAO_DIAS);

    let pastas;

    try {
        pastas = await fs.promises.readdir(POSITIONS_DIR, { withFileTypes: true });
    } catch {
        return;
    }

    for (const pasta of pastas.filter((item) => item.isDirectory())) {
        const caminho = path.join(POSITIONS_DIR, pasta.name);

        try {
            for (const arquivo of await fs.promises.readdir(caminho)) {
                if (arquivo.endsWith(".jsonl") && arquivo.slice(0, 10) < limite) {
                    await fs.promises.unlink(path.join(caminho, arquivo));
                }
            }
        } catch (error) {
            console.error("[positionStore] Erro ao limpar posições antigas:", error.message);
        }
    }
}

function iniciarLimpeza() {
    limparAntigos();

    setInterval(limparAntigos, DAY_MS).unref?.();
}

module.exports = {
    registrar,
    lerDia,
    lerIntervalo,
    diasDoMes,
    chaveDoDia,
    iniciarLimpeza,
};
