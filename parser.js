// parser.js
//
// Responsável por interpretar os pacotes crus (Buffer)
// que chegam do rastreador via TCP.
//
// Não conhece API, WebSocket ou armazenamento.
//

const OFFSET_BRASILIA_HORAS = -3;

function formatarDataHora(data, offsetBase) {
    if (!data || data.length < offsetBase + 6) {
        return {
            utc: null,
            local: null,
        };
    }

    const anoUTC = 2000 + data[offsetBase];
    const mesUTC = data[offsetBase + 1];
    const diaUTC = data[offsetBase + 2];
    const horaUTC = data[offsetBase + 3];
    const minUTC = data[offsetBase + 4];
    const segUTC = data[offsetBase + 5];

    const dataUTC = new Date(
        Date.UTC(
            anoUTC,
            mesUTC - 1,
            diaUTC,
            horaUTC,
            minUTC,
            segUTC
        )
    );

    const dataLocal = new Date(
        dataUTC.getTime() +
        OFFSET_BRASILIA_HORAS * 60 * 60 * 1000
    );

    const pad = (n) => String(n).padStart(2, "0");

    const utcString =
        `${dataUTC.getUTCFullYear()}-` +
        `${pad(dataUTC.getUTCMonth() + 1)}-` +
        `${pad(dataUTC.getUTCDate())} ` +
        `${pad(dataUTC.getUTCHours())}:` +
        `${pad(dataUTC.getUTCMinutes())}:` +
        `${pad(dataUTC.getUTCSeconds())}`;

    const localString =
        `${dataLocal.getUTCFullYear()}-` +
        `${pad(dataLocal.getUTCMonth() + 1)}-` +
        `${pad(dataLocal.getUTCDate())} ` +
        `${pad(dataLocal.getUTCHours())}:` +
        `${pad(dataLocal.getUTCMinutes())}:` +
        `${pad(dataLocal.getUTCSeconds())}`;

    return {
        utc: utcString,
        local: localString,
    };
}

/**
 * Interpreta o byte Terminal Information do protocolo GT06.
 */
function parseTerminalInformation(byte) {
    if (byte === undefined || byte === null) {
        return {
            raw: null,
            hex: null,
            alimentacaoConectada: false,
            gpsTrackingLigado: false,
            tipoAlarmeBits: 0,
            carregando: false,
            accLigado: false,
            defesaAtivada: false,
            releCortado: false,
            energiaExterna: false,
        };
    }

    return {
        raw: byte,

        hex:
            "0x" +
            byte
                .toString(16)
                .padStart(2, "0")
                .toUpperCase(),

        // Bit 7 no protocolo GT06 é o estado do RELÉ (1 = óleo/energia
        // cortado), não "alimentação conectada". O nome antigo fica por
        // compatibilidade; use `releCortado`.
        alimentacaoConectada:
            (byte & 0x80) !== 0,

        releCortado:
            (byte & 0x80) !== 0,

        gpsTrackingLigado:
            (byte & 0x40) !== 0,

        tipoAlarmeBits:
            (byte >> 3) & 0x07,

        carregando:
            (byte & 0x04) !== 0,

        // Bit 2: alimentação externa ligada (carregando a bateria
        // interna). Passar de 1 para 0 = rastreador desligado da
        // bateria do veículo.
        energiaExterna:
            (byte & 0x04) !== 0,

        accLigado:
            (byte & 0x02) !== 0,

        defesaAtivada:
            (byte & 0x01) !== 0,
    };
}

function getAlarmDescription(code) {
    switch (code) {
        case 0x01:
            return "SOS";

        case 0x02:
            return "POWER CUT";

        case 0x03:
            return "SHOCK";

        case 0x04:
            return "GEOFENCE";

        case 0x05:
            return "OVER SPEED";

        case 0x06:
            return "GPS LOST";

        default:
            return "UNKNOWN";
    }
}

function getLanguageDescription(code) {
    switch (code) {
        case 0x01:
            return "CHINESE";

        case 0x02:
            return "ENGLISH";

        default:
            return "UNKNOWN";
    }
}

function parsePacket(data) {
    if (!Buffer.isBuffer(data)) {
        throw new Error("Pacote inválido: não é Buffer.");
    }

    if (data.length < 4) {
        throw new Error("Pacote muito pequeno.");
    }

    const protocol = data[3];

    const result = {
        protocolo:
            "0x" +
            protocol
                .toString(16)
                .padStart(2, "0")
                .toUpperCase(),

        tamanho: data.length,
    };

    // Número de série
    if (data.length >= 6) {
        result.serial = data.slice(
            data.length - 6,
            data.length - 4
        );
    }

    switch (protocol) {

        // ============================================================
        // LOGIN
        // ============================================================

        case 0x01: {
            result.tipo = "LOGIN";

            if (data.length >= 12) {
                result.imei = data
                    .slice(4, 12)
                    .toString("hex");
            }

            break;
        }

        // ============================================================
        // GPS
        // ============================================================

        case 0x12: {
            result.tipo = "GPS";

            result.hex = data
                .toString("hex")
                .toUpperCase();

            if (data.length < 22) {
                break;
            }

            const dataHora =
                formatarDataHora(data, 4);

            result.dataUTC = dataHora.utc;
            result.data = dataHora.local;

            result.satelites =
                data[10] & 0x0F;

            const latRaw =
                data.readUInt32BE(11);

            const lonRaw =
                data.readUInt32BE(15);

            const latitudeAbs =
                latRaw / 1800000;

            const longitudeAbs =
                lonRaw / 1800000;

            result.velocidade =
                data[19];

            const courseStatus =
                data.readUInt16BE(20);

            result.gpsValido =
                (courseStatus & 0x1000) !== 0;

            result.curso =
                courseStatus & 0x03FF;

            // Brasil
            result.latitude =
                -latitudeAbs;

            result.longitude =
                -longitudeAbs;

            break;
        }

        // ============================================================
        // HEARTBEAT
        // ============================================================

        case 0x13: {
            result.tipo = "HEARTBEAT";

            result.hex = data
                .toString("hex")
                .toUpperCase();

            if (data.length >= 8) {
                result.status =
                    data.readUInt16LE(6);
            }

            // Conteúdo do heartbeat GT06: [4] Terminal Information,
            // [5] nível de tensão (0-6), [6] sinal GSM (0-4).
            if (data.length >= 7) {
                result.terminal =
                    parseTerminalInformation(
                        data[4]
                    );

                result.nivelVoltagem =
                    data[5];

                result.nivelGsm =
                    data[6];
            }

            break;
        }

        // ============================================================
        // ALARME 0x16
        // ============================================================

        case 0x16: {
            result.tipo = "ALARME";

            result.hex = data
                .toString("hex")
                .toUpperCase();

            if (data.length < 36) {
                throw new Error(
                    `Pacote ALARME muito pequeno: ${data.length} bytes`
                );
            }

            // --------------------------------------------------------
            // DATA / HORA
            // --------------------------------------------------------

            const dataHora =
                formatarDataHora(data, 4);

            result.dataUTC =
                dataHora.utc;

            result.data =
                dataHora.local;

            // --------------------------------------------------------
            // GPS INFO
            // --------------------------------------------------------

            result.satelites =
                data[10] & 0x0F;

            // --------------------------------------------------------
            // LATITUDE / LONGITUDE
            // --------------------------------------------------------

            const latRaw =
                data.readUInt32BE(11);

            const lonRaw =
                data.readUInt32BE(15);

            const latitudeAbs =
                latRaw / 1800000;

            const longitudeAbs =
                lonRaw / 1800000;

            result.latitude =
                -latitudeAbs;

            result.longitude =
                -longitudeAbs;

            // --------------------------------------------------------
            // VELOCIDADE
            // --------------------------------------------------------

            result.velocidade =
                data[19];

            // --------------------------------------------------------
            // CURSO + STATUS GPS
            // --------------------------------------------------------

            const courseStatus =
                data.readUInt16BE(20);

            result.gpsValido =
                (courseStatus & 0x1000) !== 0;

            result.curso =
                courseStatus & 0x03FF;

            // --------------------------------------------------------
            // LBS
            // --------------------------------------------------------

            result.lbs = {
                tamanho: data[22],

                mcc:
                    data.readUInt16BE(23),

                mnc:
                    data[25],

                lac:
                    data.readUInt16BE(26),

                cellId:
                    data.readUIntBE(28, 3),
            };

            // --------------------------------------------------------
            // TERMINAL INFORMATION
            // --------------------------------------------------------

            const terminalInfoByte =
                data[31];

            result.terminal =
                parseTerminalInformation(
                    terminalInfoByte
                );

            // --------------------------------------------------------
            // VOLTAGEM
            // --------------------------------------------------------

            result.nivelVoltagem =
                data[32];

            // --------------------------------------------------------
            // GSM
            // --------------------------------------------------------

            result.nivelGsm =
                data[33];

            // --------------------------------------------------------
            // ALARME / IDIOMA
            // --------------------------------------------------------

            result.codigoAlarme =
                data[34];

            result.alarme =
                getAlarmDescription(
                    result.codigoAlarme
                );

            result.codigoIdioma =
                data[35];

            result.idioma =
                getLanguageDescription(
                    result.codigoIdioma
                );

            // --------------------------------------------------------
            // INFORMAÇÕES EXTRAS
            // --------------------------------------------------------

            result.accLigado =
                result.terminal.accLigado;

            result.defesaAtivada =
                result.terminal.defesaAtivada;

            result.carregando =
                result.terminal.carregando;

            result.alarmeDescricao =
                result.alarme === "SHOCK"
                    ? "Choque / Vibração"
                    : result.alarme;

            break;
        }

        // ============================================================
        // EVENTO / MOVIMENTO
        // ============================================================

        case 0x18: {
            result.tipo = "EVENTO";

            result.hex = data
                .toString("hex")
                .toUpperCase();

            break;
        }

        // ============================================================
        // DESCONHECIDO
        // ============================================================

        default: {
            result.tipo = "DESCONHECIDO";

            result.hex = data
                .toString("hex")
                .toUpperCase();

            break;
        }
    }

    return result;
}

module.exports = parsePacket;