// utils/response.js
// Monta a resposta (ACK) que o servidor devolve ao rastreador depois de
// um LOGIN ou HEARTBEAT. Sem esse ACK, muitos modelos GT06 entendem que
// o servidor não respondeu e derrubam a conexão pouco depois.

const { crc16itu } = require("./crc");

const START = Buffer.from([0x78, 0x78]);
const STOP = Buffer.from([0x0D, 0x0A]);

function buildAck(protocol, serialBuffer) {
    const protocolByte = Buffer.from([protocol]);

    // Se por algum motivo não conseguimos extrair o serial do pacote
    // original, usamos 0x0001 como fallback em vez de quebrar a resposta.
    const serial = (serialBuffer && serialBuffer.length === 2)
        ? serialBuffer
        : Buffer.from([0x00, 0x01]);

    // Length = protocolo(1) + serial(2) + crc(2)
    const lengthByte = Buffer.from([protocolByte.length + serial.length + 2]);

    const body = Buffer.concat([lengthByte, protocolByte, serial]);

    const crcValue = crc16itu(body);
    const crcBuffer = Buffer.alloc(2);
    crcBuffer.writeUInt16BE(crcValue, 0);

    return Buffer.concat([START, body, crcBuffer, STOP]);
}

module.exports = { buildAck };
