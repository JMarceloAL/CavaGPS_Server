// utils/response.js
// Monta os pacotes que o servidor envia ao rastreador: os ACKs de
// LOGIN / HEARTBEAT / ALARME, a resposta ao pedido de hora (0x8A) e os
// comandos de texto (0x80). Sem o ACK, muitos modelos GT06 entendem que
// o servidor não respondeu e derrubam a conexão pouco depois.
//
//   78 78 | tamanho (1) | protocolo | conteúdo | serial (2) | CRC (2) | 0D 0A
//   79 79 | tamanho (2) | ...                                (pacote longo)
//
// "tamanho" conta do protocolo até o CRC. O CRC vai do tamanho ao serial.
const { crc16itu } = require("./crc");

const START_CURTO = Buffer.from([0x78, 0x78]);
const START_LONGO = Buffer.from([0x79, 0x79]);
const STOP = Buffer.from([0x0D, 0x0A]);

function serialOuPadrao(serialBuffer) {
    // Se por algum motivo não conseguimos extrair o serial do pacote
    // original, usamos 0x0001 como fallback em vez de quebrar a resposta.
    return (serialBuffer && serialBuffer.length === 2)
        ? serialBuffer
        : Buffer.from([0x00, 0x01]);
}

function buildPacket(protocol, content = Buffer.alloc(0), serialBuffer = null) {
    const serial = serialOuPadrao(serialBuffer);

    // protocolo(1) + conteúdo + serial(2) + crc(2)
    const tamanho = 1 + content.length + serial.length + 2;
    const longo = tamanho > 0xFF;

    const lengthBuffer = Buffer.alloc(longo ? 2 : 1);

    if (longo) {
        lengthBuffer.writeUInt16BE(tamanho, 0);
    } else {
        lengthBuffer.writeUInt8(tamanho, 0);
    }

    const body = Buffer.concat([
        lengthBuffer,
        Buffer.from([protocol]),
        content,
        serial,
    ]);

    const crcBuffer = Buffer.alloc(2);
    crcBuffer.writeUInt16BE(crc16itu(body), 0);

    return Buffer.concat([longo ? START_LONGO : START_CURTO, body, crcBuffer, STOP]);
}

function buildAck(protocol, serialBuffer) {
    return buildPacket(protocol, Buffer.alloc(0), serialBuffer);
}

/**
 * Resposta ao pedido de hora (0x8A): data/hora atual em UTC.
 */
function buildTimeResponse(serialBuffer, agora = new Date()) {
    const content = Buffer.from([
        agora.getUTCFullYear() - 2000,
        agora.getUTCMonth() + 1,
        agora.getUTCDate(),
        agora.getUTCHours(),
        agora.getUTCMinutes(),
        agora.getUTCSeconds(),
    ]);

    return buildPacket(0x8A, content, serialBuffer);
}

/**
 * Comando de texto (0x80), o mesmo texto que se mandaria por SMS
 * (ex: "STATUS#"). O rastreador devolve a resposta num pacote 0x15 ou
 * 0x21 com a mesma "flag do servidor", que usamos pra casar resposta e
 * comando.
 *
 *   tamanho do comando (1) = 4 + N | flag do servidor (4) | texto (N)
 *   [+ idioma (2), só para modelos que exigem]
 */
function buildCommand(texto, flagServidor, serialBuffer, { comIdioma = false } = {}) {
    const textoBuffer = Buffer.from(String(texto), "ascii");

    const flag = Buffer.alloc(4);
    flag.writeUInt32BE(flagServidor >>> 0, 0);

    const partes = [
        Buffer.from([4 + textoBuffer.length]),
        flag,
        textoBuffer,
    ];

    if (comIdioma) {
        partes.push(Buffer.from([0x00, 0x02]));
    }

    return buildPacket(0x80, Buffer.concat(partes), serialBuffer);
}

module.exports = { buildPacket, buildAck, buildTimeResponse, buildCommand };
