// tcp/frameDecoder.js
//
// Separa o fluxo TCP do rastreador em pacotes GT06 completos.
//
// O TCP não respeita o limite dos pacotes: um único evento "data" pode
// trazer vários pacotes grudados (o rastreador despeja o buffer inteiro
// ao reconectar) ou só um pedaço de um pacote. Cada conexão tem o seu
// FrameDecoder, que acumula os bytes e devolve só pacotes inteiros, já
// com o CRC conferido.
//
//   78 78 | tamanho (1 byte)  | protocolo ... serial | CRC (2) | 0D 0A
//   79 79 | tamanho (2 bytes) | protocolo ... serial | CRC (2) | 0D 0A
//
// "tamanho" conta do protocolo até o CRC (inclusive). O CRC é calculado
// do campo tamanho até o serial.

const { crc16itu } = require("../utils/crc");

// protocolo(1) + serial(2) + crc(2): menor pacote possível.
const TAMANHO_MINIMO = 5;

// Pacote 79 79 maior que isso é cabeçalho falso (lixo que por acaso
// começa com 79 79) — sem esse limite, esperaríamos até 64 KB chegarem.
const TAMANHO_MAXIMO_LONGO = 2048;

// Acumulado sem formar pacote nenhum: descarta pra não crescer sem fim.
const MAX_BUFFER = 64 * 1024;

function ehInicio(buffer, i) {
    return (
        (buffer[i] === 0x78 && buffer[i + 1] === 0x78) ||
        (buffer[i] === 0x79 && buffer[i + 1] === 0x79)
    );
}

function acharInicio(buffer, aPartirDe = 0) {
    for (let i = aPartirDe; i < buffer.length - 1; i++) {
        if (ehInicio(buffer, i)) {
            return i;
        }
    }

    return -1;
}

/**
 * Tamanho total do pacote que começa em `i`, se ele estiver INTEIRO no
 * buffer, terminar em 0D 0A e tiver CRC correto. Senão, 0.
 */
function pacoteInteiroEm(buffer, i) {
    if (!ehInicio(buffer, i)) {
        return 0;
    }

    const longo = buffer[i] === 0x79;
    const cabecalho = longo ? 4 : 3;

    if (buffer.length < i + cabecalho) {
        return 0;
    }

    const tamanho = longo ? buffer.readUInt16BE(i + 2) : buffer[i + 2];
    const total = cabecalho + tamanho + 2;

    if (
        tamanho < TAMANHO_MINIMO ||
        buffer.length < i + total ||
        buffer[i + total - 2] !== 0x0D ||
        buffer[i + total - 1] !== 0x0A
    ) {
        return 0;
    }

    const crcRecebido = buffer.readUInt16BE(i + total - 4);
    const crcCalculado = crc16itu(buffer.subarray(i + 2, i + total - 4));

    return crcRecebido === crcCalculado ? total : 0;
}

/**
 * Enquanto esperamos o resto de um pacote, confere se já há um pacote
 * INTEIRO e válido mais adiante. Se houver, o "pacote incompleto" era
 * um cabeçalho falso (lixo com 78 78 e um tamanho grande) e não pode
 * segurar os pacotes de verdade que vieram depois dele.
 */
function proximoPacoteValido(buffer) {
    let i = acharInicio(buffer, 1);

    while (i !== -1) {
        if (pacoteInteiroEm(buffer, i)) {
            return i;
        }

        i = acharInicio(buffer, i + 1);
    }

    return -1;
}

class FrameDecoder {
    constructor() {
        this.buffer = Buffer.alloc(0);
    }

    /**
     * Acrescenta os bytes recebidos. Retorna:
     *   pacotes:     [{ frame, crcValido }] na ordem em que chegaram
     *   descartados: [Buffer] bytes que não formavam pacote nenhum
     */
    push(chunk) {
        this.buffer = this.buffer.length
            ? Buffer.concat([this.buffer, chunk])
            : Buffer.from(chunk);

        const pacotes = [];
        const descartados = [];

        const descartar = (quantidade) => {
            descartados.push(Buffer.from(this.buffer.subarray(0, quantidade)));
            this.buffer = this.buffer.subarray(quantidade);
        };

        while (this.buffer.length >= 2) {
            const inicio = acharInicio(this.buffer);

            if (inicio === -1) {
                // Guarda o último byte: pode ser a primeira metade de um
                // 78 78 / 79 79 que termina no próximo chunk.
                const ultimo = this.buffer[this.buffer.length - 1];
                const manter = ultimo === 0x78 || ultimo === 0x79 ? 1 : 0;

                if (this.buffer.length - manter > 0) {
                    descartar(this.buffer.length - manter);
                }

                break;
            }

            if (inicio > 0) {
                descartar(inicio);
            }

            const longo = this.buffer[0] === 0x79;
            const cabecalho = longo ? 4 : 3;

            if (this.buffer.length < cabecalho) {
                break;
            }

            const tamanho = longo
                ? this.buffer.readUInt16BE(2)
                : this.buffer[2];

            if (
                tamanho < TAMANHO_MINIMO ||
                (longo && tamanho > TAMANHO_MAXIMO_LONGO)
            ) {
                // Cabeçalho falso: pula um byte e procura de novo.
                descartar(1);
                continue;
            }

            const total = cabecalho + tamanho + 2;

            if (this.buffer.length < total) {
                const adiante = proximoPacoteValido(this.buffer);

                if (adiante !== -1) {
                    descartar(adiante);
                    continue;
                }

                // Pacote incompleto: espera o resto chegar.
                break;
            }

            if (
                this.buffer[total - 2] !== 0x0D ||
                this.buffer[total - 1] !== 0x0A
            ) {
                // O tamanho não termina em 0D 0A: não era um início de
                // pacote de verdade. Pula um byte e ressincroniza.
                descartar(1);
                continue;
            }

            const frame = Buffer.from(this.buffer.subarray(0, total));
            this.buffer = this.buffer.subarray(total);

            const crcRecebido = frame.readUInt16BE(total - 4);
            const crcCalculado = crc16itu(frame.subarray(2, total - 4));

            pacotes.push({
                frame,
                crcValido: crcRecebido === crcCalculado,
            });
        }

        if (this.buffer.length > MAX_BUFFER) {
            descartar(this.buffer.length);
        }

        return { pacotes, descartados };
    }

    /** Bytes ainda esperando completar um pacote. */
    get pendentes() {
        return this.buffer.length;
    }
}

module.exports = FrameDecoder;
