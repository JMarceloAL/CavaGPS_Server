// data/dailyLog.js
//
// Registro POR DIA em JSONL, para a tela Histórico do app filtrar
// qualquer dia do último ano (ver data/dayHistory.js):
//
//   data/<pasta>/<imei>/<AAAA-MM-DD>.jsonl   (dia de Brasília)
//
// Uma linha por registro, só acrescentando no fim (appendBuffer). Se o
// mesmo id for gravado de novo, na leitura vale a última versão.
//
// Variável de ambiente:
//   RETENCAO_DIAS=366   dias guardados (alertas, paradas, posições e
//                       resumo das rotas). 366 = sempre dá para abrir o
//                       mesmo dia do ano anterior, mesmo em ano bissexto.

const fs = require("fs");
const path = require("path");

const { criarAppender } = require("./appendBuffer");

const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const RETENCAO_DIAS = Math.max(1, parseInt(process.env.RETENCAO_DIAS, 10) || 366);

const DIA_VALIDO = /^\d{4}-\d{2}-\d{2}$/;
const MES_VALIDO = /^\d{4}-\d{2}$/;

/** Dia de Brasília (AAAA-MM-DD) de um instante em ms. */
function chaveDoDia(ms) {
    return new Date(ms + BRASILIA_OFFSET_MS).toISOString().slice(0, 10);
}

/** Dia mais antigo que ainda deve ser guardado. */
function primeiroDiaGuardado(agoraMs = Date.now(), retencaoDias = RETENCAO_DIAS) {
    return chaveDoDia(agoraMs - (retencaoDias - 1) * DAY_MS);
}

function soDigitosELetras(texto) {
    return String(texto).replace(/[^0-9A-Za-z]/g, "");
}

/**
 * Cria um registro diário guardado em `pasta`. `nome` só aparece nos
 * logs de erro.
 */
function criarDiario(nome, pasta) {
    const appender = criarAppender(nome);

    // Rastreadores com algo gravado nesta execução (o appender só vai ao
    // disco de segundo em segundo; a pasta pode ainda não existir).
    const gravados = new Set();

    function pastaDo(imei) {
        return path.join(pasta, soDigitosELetras(imei));
    }

    /** Acrescenta `registro` (com `id`) ao dia de `quandoISO`. */
    function registrar(imei, quandoISO, registro) {
        const ms = Date.parse(quandoISO);

        if (!imei || !Number.isFinite(ms) || !registro) {
            return;
        }

        appender.adicionar(
            path.join(pastaDo(imei), `${chaveDoDia(ms)}.jsonl`),
            JSON.stringify(registro)
        );

        gravados.add(soDigitosELetras(imei));
    }

    /**
     * Registros de um dia, na ordem em que foram gravados (sem repetir
     * id). null = não existe arquivo para esse dia (diferente de um dia
     * gravado sem nada).
     */
    async function lerDia(imei, dia) {
        if (!DIA_VALIDO.test(String(dia))) {
            return null;
        }

        await appender.flush();

        let conteudo;

        try {
            conteudo = await fs.promises.readFile(
                path.join(pastaDo(imei), `${dia}.jsonl`),
                "utf8"
            );
        } catch {
            return null;
        }

        const porId = new Map();
        let semId = 0;

        for (const linha of conteudo.split("\n")) {
            if (!linha.trim()) {
                continue;
            }

            try {
                const registro = JSON.parse(linha);

                porId.set(registro?.id ?? `sem-id-${semId++}`, registro);
            } catch {
                // Linha corrompida (queda de energia no meio da escrita).
            }
        }

        return [...porId.values()];
    }

    /** Dias (AAAA-MM-DD) de um mês (AAAA-MM) que têm arquivo. */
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

    /** Apaga os dias anteriores a `primeiroDia` (AAAA-MM-DD). */
    async function limparAntigos(primeiroDia) {
        let pastas;

        try {
            pastas = await fs.promises.readdir(pasta, { withFileTypes: true });
        } catch {
            return;
        }

        for (const item of pastas.filter((entrada) => entrada.isDirectory())) {
            const caminho = path.join(pasta, item.name);

            try {
                for (const arquivo of await fs.promises.readdir(caminho)) {
                    if (arquivo.endsWith(".jsonl") && arquivo.slice(0, 10) < primeiroDia) {
                        await fs.promises.unlink(path.join(caminho, arquivo));
                    }
                }
            } catch (error) {
                console.error(`[${nome}] Erro ao limpar dias antigos:`, error.message);
            }
        }
    }

    /** true se já existe alguma coisa gravada para esse rastreador. */
    function temRegistros(imei) {
        return gravados.has(soDigitosELetras(imei)) || fs.existsSync(pastaDo(imei));
    }

    return {
        registrar,
        lerDia,
        diasDoMes,
        limparAntigos,
        temRegistros,
        flush: appender.flush,
    };
}

module.exports = {
    criarDiario,
    chaveDoDia,
    primeiroDiaGuardado,
    RETENCAO_DIAS,
    DIA_VALIDO,
    MES_VALIDO,
    DAY_MS,
};
