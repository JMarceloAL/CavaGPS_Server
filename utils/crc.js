// utils/crc.js
// CRC-16/X-25 (também chamado de CRC-ITU), é o algoritmo de checksum
// usado pelo protocolo GT06 tanto para validar pacotes recebidos quanto
// para montar as respostas (ACK) que mandamos de volta ao rastreador.

function crc16itu(buffer) {
    let crc = 0xFFFF;

    for (let i = 0; i < buffer.length; i++) {
        crc ^= buffer[i];

        for (let j = 0; j < 8; j++) {
            if (crc & 0x0001) {
                crc = (crc >> 1) ^ 0x8408;
            } else {
                crc = crc >> 1;
            }
        }
    }

    crc = (~crc) & 0xFFFF;
    return crc;
}

module.exports = { crc16itu };
