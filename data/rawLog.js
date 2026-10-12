// data/rawLog.js
//
// Log BRUTO de tudo que passa pela conexão TCP com os rastreadores:
// cada pacote recebido (RX) e enviado (TX), em hexadecimal, exatamente
// como trafegou. Serve para depurar, mapear protocolos/alarmes novos e
// montar testes com pacotes reais.
//
//   data/raw/<imei>/<AAAA-MM-DD>.log   (dia no horário de Brasília)
//
// Uma linha por pacote, separada por TAB:
//
//   horário ISO (UTC) | RX/TX | IP | hex | observação
//
// Pacotes de antes do LOGIN (IMEI ainda desconhecido) vão para
// data/raw/sem-imei/. Arquivos mais antigos que RAW_LOG_DIAS (padrão 30)
// são apagados uma vez por dia. RAW_LOG=0 desliga o log.

const fs = require("fs");
const path = require("path");

const { criarAppender } = require("./appendBuffer");

const RAW_DIR = path.join(__dirname, "raw");

const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const ATIVO = process.env.RAW_LOG !== "0";

const RETENCAO_DIAS = Math.max(1, parseInt(process.env.RAW_LOG_DIAS, 10) || 30);

const appender = criarAppender("rawLog");

function pastaDo(imei) {
    const seguro = String(imei || "").replace(/[^0-9A-Za-z]/g, "");

    return path.join(RAW_DIR, seguro || "sem-imei");
}

function chaveDoDia(ms) {
    return new Date(ms + BRASILIA_OFFSET_MS).toISOString().slice(0, 10);
}

function limparTexto(valor) {
    return String(valor ?? "").replace(/[\t\r\n]+/g, " ").trim();
}

/**
 * Registra um pacote. `direcao`: "RX" (do rastreador) ou "TX" (para o
 * rastreador).
 */
function registrar({ imei, ip, direcao, buffer, nota }) {
    if (!ATIVO || !buffer) {
        return;
    }

    const agora = Date.now();

    const linha = [
        new Date(agora).toISOString(),
        direcao,
        limparTexto(ip) || "-",
        Buffer.isBuffer(buffer) ? buffer.toString("hex").toUpperCase() : limparTexto(buffer),
        limparTexto(nota),
    ].join("\t");

    appender.adicionar(
        path.join(pastaDo(imei), `${chaveDoDia(agora)}.log`),
        linha
    );
}

/**
 * Últimas `limite` linhas de um dia (AAAA-MM-DD), mais recentes por
 * último. Grava o pendente antes, pra incluir o que acabou de chegar.
 */
async function lerDia(imei, dia, limite = 500) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dia))) {
        return { error: "Data inválida. Use o formato AAAA-MM-DD." };
    }

    await appender.flush();

    const arquivo = path.join(pastaDo(imei), `${dia}.log`);

    let conteudo;

    try {
        conteudo = await fs.promises.readFile(arquivo, "utf8");
    } catch {
        return { value: { dia, total: 0, linhas: [] } };
    }

    const todas = conteudo.split("\n").filter(Boolean);

    const linhas = todas.slice(-limite).map((linha) => {
        const [horario, direcao, ip, hex, nota] = linha.split("\t");

        return { horario, direcao, ip, hex, nota: nota || "" };
    });

    return { value: { dia, total: todas.length, linhas } };
}

async function limparAntigos() {
    const limite = chaveDoDia(Date.now() - RETENCAO_DIAS * DAY_MS);

    let pastas;

    try {
        pastas = await fs.promises.readdir(RAW_DIR, { withFileTypes: true });
    } catch {
        return;
    }

    for (const pasta of pastas.filter((item) => item.isDirectory())) {
        const caminho = path.join(RAW_DIR, pasta.name);

        try {
            for (const arquivo of await fs.promises.readdir(caminho)) {
                const dia = arquivo.slice(0, 10);

                if (arquivo.endsWith(".log") && dia < limite) {
                    await fs.promises.unlink(path.join(caminho, arquivo));
                }
            }
        } catch (error) {
            console.error("[rawLog] Erro ao limpar logs antigos:", error.message);
        }
    }
}

function iniciarLimpeza() {
    if (!ATIVO) {
        return;
    }

    limparAntigos();

    setInterval(limparAntigos, DAY_MS).unref?.();
}

module.exports = {
    registrar,
    lerDia,
    iniciarLimpeza,
    chaveDoDia,
};
