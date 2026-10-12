// parser.js
//
// Responsável por interpretar os pacotes crus (Buffer)
// que chegam do rastreador via TCP.
//
// Recebe UM pacote inteiro (já separado pelo tcp/frameDecoder.js) e
// devolve um objeto com os campos decodificados. Não conhece API,
// WebSocket ou armazenamento.
//
//   78 78 | tamanho (1) | protocolo | conteúdo | serial (2) | CRC (2) | 0D 0A
//   79 79 | tamanho (2) | protocolo | conteúdo | serial (2) | CRC (2) | 0D 0A
//
// Cada protocolo tem o seu decodificador na tabela DECODIFICADORES, que
// recebe só o CONTEÚDO (sem cabeçalho, serial e CRC). Assim os índices
// são os mesmos nos dois formatos de cabeçalho.
//

const OFFSET_BRASILIA_HORAS = -3;

function hexByte(valor) {
    return "0x" + valor.toString(16).padStart(2, "0").toUpperCase();
}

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

        hex: hexByte(byte),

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

// =====================================================================
// ALARMES
// =====================================================================
//
// Códigos do byte de alarme (pacotes 0x16 / 0x26), conforme o protocolo
// GT06. Os já vistos no J16 até agora: 0x00, 0x03 e 0x09. Os outros
// vêm da especificação e ainda precisam ser confirmados com pacotes
// reais (ver data/raw/ e a página de administração).
//
// `movimento`: o alarme indica que o veículo foi mexido — conta como
// "alarme pendente" para confirmar o início de uma rota.

const ALARMES = {
    0x00: { nome: "NORMAL", descricao: "Sem alarme" },
    0x01: { nome: "SOS", descricao: "Botão SOS" },
    0x02: { nome: "POWER CUT", descricao: "Corte de alimentação" },
    0x03: { nome: "SHOCK", descricao: "Choque / Vibração", movimento: true },
    0x04: { nome: "GEOFENCE ENTER", descricao: "Entrou na cerca do rastreador" },
    0x05: { nome: "GEOFENCE EXIT", descricao: "Saiu da cerca do rastreador" },
    0x06: { nome: "OVER SPEED", descricao: "Excesso de velocidade (rastreador)", movimento: true },
    0x09: { nome: "MOVEMENT", descricao: "Deslocamento / Movimento", movimento: true },
    0x0A: { nome: "GPS BLIND IN", descricao: "Entrou em área sem GPS" },
    0x0B: { nome: "GPS BLIND OUT", descricao: "Saiu da área sem GPS" },
    0x0C: { nome: "POWER ON", descricao: "Rastreador ligado" },
    0x0D: { nome: "GPS FIRST FIX", descricao: "Primeira posição do GPS" },
    0x0E: { nome: "LOW EXTERNAL BATTERY", descricao: "Bateria externa baixa" },
    0x0F: { nome: "LOW BATTERY PROTECTION", descricao: "Proteção de bateria baixa" },
    0x10: { nome: "SIM CHANGE", descricao: "Troca de chip" },
    0x11: { nome: "POWER OFF", descricao: "Rastreador desligado" },
    0x13: { nome: "TAMPER", descricao: "Violação / Remoção do rastreador" },
    0x14: { nome: "DOOR", descricao: "Porta aberta" },
    0x19: { nome: "LOW BATTERY", descricao: "Bateria interna baixa" },
    0xFE: { nome: "ACC ON", descricao: "Ignição ligada" },
    0xFF: { nome: "ACC OFF", descricao: "Ignição desligada" },
};

function getAlarm(code) {
    return ALARMES[code] || { nome: "UNKNOWN", descricao: `Alarme desconhecido (${hexByte(code ?? 0)})` };
}

function getAlarmDescription(code) {
    return getAlarm(code).nome;
}

// Nível 0-6 do byte de tensão e 0-4 do byte de sinal GSM (heartbeat e
// alarme), conforme o protocolo GT06.
const NIVEIS_VOLTAGEM = [
    "Sem energia (desligando)",
    "Extremamente baixa",
    "Muito baixa",
    "Baixa",
    "Média",
    "Alta",
    "Muito alta",
];

const NIVEIS_GSM = [
    "Sem sinal",
    "Extremamente fraco",
    "Fraco",
    "Bom",
    "Forte",
];

function decodificarNiveis(result, voltagem, gsm) {
    result.nivelVoltagem = voltagem;
    result.nivelGsm = gsm;
    result.nivelVoltagemDescricao = NIVEIS_VOLTAGEM[voltagem] ?? null;
    result.nivelGsmDescricao = NIVEIS_GSM[gsm] ?? null;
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

// =====================================================================
// BLOCOS COMUNS
// =====================================================================

/**
 * Bloco GPS (18 bytes) presente nos pacotes de posição e de alarme:
 * data/hora (6), satélites (1), latitude (4), longitude (4),
 * velocidade (1), curso + status (2).
 */
function decodificarBlocoGps(c, o, result) {
    const dataHora = formatarDataHora(c, o);

    result.dataUTC = dataHora.utc;
    result.data = dataHora.local;

    result.satelites = c[o + 6] & 0x0F;

    const latitudeAbs = c.readUInt32BE(o + 7) / 1800000;
    const longitudeAbs = c.readUInt32BE(o + 11) / 1800000;

    result.velocidade = c[o + 15];

    const courseStatus = c.readUInt16BE(o + 16);

    result.gpsValido = (courseStatus & 0x1000) !== 0;
    result.curso = courseStatus & 0x03FF;

    // Brasil: hemisfério Sul/Oeste forçado (ver CLAUDE.md).
    result.latitude = -latitudeAbs;
    result.longitude = -longitudeAbs;

    return o + 18;
}

/**
 * Torre de celular (LBS): MCC (2), MNC (1 ou 2), LAC (2), Cell ID (3).
 * No 4G, o bit mais alto do MCC indica MNC com 2 bytes.
 */
function decodificarLbs(c, o) {
    if (c.length < o + 8) {
        return { lbs: null, proximo: o };
    }

    let mcc = c.readUInt16BE(o);
    let p = o + 2;
    let mnc;

    if (mcc & 0x8000) {
        mcc &= 0x7FFF;

        if (c.length < p + 7) {
            return { lbs: null, proximo: o };
        }

        mnc = c.readUInt16BE(p);
        p += 2;
    } else {
        mnc = c[p];
        p += 1;
    }

    const lac = c.readUInt16BE(p);
    p += 2;

    const cellId = c.readUIntBE(p, 3);
    p += 3;

    return { lbs: { mcc, mnc, lac, cellId }, proximo: p };
}

/**
 * Fuso horário informado no LOGIN (modelos mais novos): 12 bits altos
 * = fuso × 100, bit 3 = 0 leste / 1 oeste.
 */
function decodificarFuso(palavra) {
    const valor = palavra >> 4;
    const horas = Math.floor(valor / 100);
    const minutos = valor % 100;
    const oeste = (palavra & 0x08) !== 0;

    const total = (horas * 60 + minutos) * (oeste ? -1 : 1);
    const sinal = total < 0 ? "-" : "+";

    return {
        minutos: total,
        texto: `GMT${sinal}${horas}:${String(minutos).padStart(2, "0")}`,
    };
}

function textoAscii(buffer) {
    return buffer.toString("latin1").replace(/\0+$/g, "").trim();
}

/** "CHAVE=valor;CHAVE2=valor2" -> { CHAVE: "valor", ... } */
function chaveValor(texto) {
    const resultado = {};

    for (const parte of String(texto).split(";")) {
        const [chave, ...resto] = parte.split("=");

        if (chave && chave.trim() && resto.length) {
            resultado[chave.trim()] = resto.join("=").trim();
        }
    }

    return resultado;
}

// =====================================================================
// DECODIFICADORES POR PROTOCOLO
// =====================================================================

function decodificarLogin(c, result) {
    if (c.length >= 8) {
        result.imei = c.subarray(0, 8).toString("hex");
    }

    // Modelos mais novos mandam também o tipo do aparelho (2 bytes) e
    // o fuso horário configurado (2 bytes).
    if (c.length >= 10) {
        result.tipoDispositivo = c.subarray(8, 10).toString("hex").toUpperCase();
    }

    if (c.length >= 12) {
        result.fusoHorario = decodificarFuso(c.readUInt16BE(10));
    }
}

function decodificarGps(c, result) {
    if (c.length < 18) {
        return;
    }

    const p = decodificarBlocoGps(c, 0, result);

    const { lbs } = decodificarLbs(c, p);

    if (lbs) {
        result.lbs = lbs;
    }
}

/**
 * 0x22 (GT06N / Concox): GPS + LBS + ACC + modo de envio + reenvio.
 * O byte "reenvio" diz se é um ponto antigo do buffer (1) ou em tempo
 * real (0) — mais confiável que comparar horários.
 */
function decodificarGpsEstendido(c, result) {
    if (c.length < 18) {
        return;
    }

    const p = decodificarBlocoGps(c, 0, result);

    const { lbs, proximo } = decodificarLbs(c, p);

    if (lbs) {
        result.lbs = lbs;
    }

    if (c.length >= proximo + 3) {
        result.accLigado = c[proximo] === 0x01;
        result.modoEnvio = c[proximo + 1];
        result.reenvio = c[proximo + 2] === 0x01;
    }

    if (c.length >= proximo + 7) {
        result.hodometroMetros = c.readUInt32BE(proximo + 3);
    }
}

function decodificarHeartbeat(c, result) {
    // Conteúdo do heartbeat GT06: [0] Terminal Information,
    // [1] nível de tensão (0-6), [2] sinal GSM (0-4), [3-4] idioma.
    if (c.length < 1) {
        return;
    }

    // `status` = byte Terminal Information cru (antes saía um número
    // sem significado, misturando o GSM com o byte seguinte).
    result.status = c[0];

    result.terminal = parseTerminalInformation(c[0]);

    if (c.length >= 3) {
        decodificarNiveis(result, c[1], c[2]);
    }
}

function decodificarAlarme(c, result) {
    // Bloco GPS (18) + LBS com tamanho (9) + status (3) + alarme (2).
    if (c.length < 32) {
        throw new Error(
            `Pacote ALARME muito pequeno: ${c.length} bytes de conteúdo`
        );
    }

    // --------------------------------------------------------
    // DATA / HORA, GPS, VELOCIDADE, CURSO
    // --------------------------------------------------------

    decodificarBlocoGps(c, 0, result);

    // --------------------------------------------------------
    // LBS (precedido por 1 byte de tamanho)
    // --------------------------------------------------------

    result.lbs = {
        tamanho: c[18],

        mcc:
            c.readUInt16BE(19),

        mnc:
            c[21],

        lac:
            c.readUInt16BE(22),

        cellId:
            c.readUIntBE(24, 3),
    };

    // --------------------------------------------------------
    // TERMINAL INFORMATION, VOLTAGEM, GSM
    // --------------------------------------------------------

    result.terminal =
        parseTerminalInformation(
            c[27]
        );

    decodificarNiveis(result, c[28], c[29]);

    // --------------------------------------------------------
    // ALARME / IDIOMA
    // --------------------------------------------------------

    result.codigoAlarme =
        c[30];

    const alarme = getAlarm(result.codigoAlarme);

    result.alarme = alarme.nome;
    result.alarmeDescricao = alarme.descricao;
    result.alarmeMovimento = alarme.movimento === true;
    result.alarmeConhecido = Boolean(ALARMES[result.codigoAlarme]);

    result.codigoIdioma =
        c[31];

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
}

/**
 * 0x15 (GT06): resposta a um comando, em texto.
 *   tamanho (1) = 4 + N | flag do servidor (4) | texto (N) | [idioma (2)]
 */
function decodificarRespostaTexto(c, result) {
    if (c.length < 5) {
        return;
    }

    const tamanho = c[0];
    const fim = Math.min(c.length, 1 + tamanho);

    result.flagServidor = c.readUInt32BE(1);
    result.resposta = textoAscii(c.subarray(5, Math.max(5, fim)));
}

/**
 * 0x21 (Concox, cabeçalho 79 79): resposta a um comando.
 *   flag do servidor (4) | codificação (1: 0x01 ASCII, 0x02 UTF-16) | texto
 */
function decodificarRespostaLonga(c, result) {
    if (c.length < 5) {
        return;
    }

    result.flagServidor = c.readUInt32BE(0);

    const codificacao = c[4];
    const texto = c.subarray(5);

    if (codificacao === 0x02) {
        // UTF-16 big-endian -> inverte os pares pra usar o utf16le do Node.
        const invertido = Buffer.from(texto);

        if (invertido.length % 2 === 0) {
            invertido.swap16();
        }

        result.resposta = invertido.toString("utf16le").trim();
    } else {
        result.resposta = textoAscii(texto);
    }
}

/**
 * 0x94 (cabeçalho 79 79): transmissão de informações. O primeiro byte
 * diz o tipo.
 */
function decodificarInformacao(c, result) {
    if (c.length < 1) {
        return;
    }

    const subtipo = c[0];
    const dados = c.subarray(1);

    result.subtipo = hexByte(subtipo);
    result.dadosHex = dados.toString("hex").toUpperCase();

    switch (subtipo) {
        // Tensão da alimentação externa, em centésimos de volt.
        case 0x00:
            if (dados.length >= 2) {
                result.informacao = "TENSAO_EXTERNA";
                result.tensaoExterna = dados.readUInt16BE(0) / 100;
            }
            break;

        // Status do terminal em texto: "ALM1=..;STA1=..;DYD=..;..."
        case 0x04:
            result.informacao = "STATUS_TEXTO";
            result.texto = textoAscii(dados);
            result.valores = chaveValor(result.texto);
            break;

        // Estado da porta (bit 0).
        case 0x05:
            if (dados.length >= 1) {
                result.informacao = "PORTA";
                result.portaAberta = (dados[0] & 0x01) !== 0;
            }
            break;

        // IMEI (8) + IMSI (8) + ICCID (10) do chip.
        case 0x0A:
            if (dados.length >= 26) {
                result.informacao = "CHIP";
                result.imsi = dados.subarray(8, 16).toString("hex").replace(/^0+/, "");
                result.iccid = dados.subarray(16, 26).toString("hex").toUpperCase().replace(/F+$/, "");
            }
            break;

        default:
            result.informacao = "DESCONHECIDA";
            break;
    }
}

const DECODIFICADORES = {
    0x01: { tipo: "LOGIN", decodificar: decodificarLogin, semHex: true },
    0x12: { tipo: "GPS", decodificar: decodificarGps },
    0x22: { tipo: "GPS", decodificar: decodificarGpsEstendido },
    0x13: { tipo: "HEARTBEAT", decodificar: decodificarHeartbeat },
    0x16: { tipo: "ALARME", decodificar: decodificarAlarme },
    0x26: { tipo: "ALARME", decodificar: decodificarAlarme },
    0x18: { tipo: "EVENTO" },
    0x15: { tipo: "RESPOSTA_COMANDO", decodificar: decodificarRespostaTexto },
    0x21: { tipo: "RESPOSTA_COMANDO", decodificar: decodificarRespostaLonga },
    0x8A: { tipo: "PEDIDO_HORA" },
    0x94: { tipo: "INFORMACAO", decodificar: decodificarInformacao },
};

// =====================================================================
// ENTRADA
// =====================================================================

function parsePacket(data) {
    if (!Buffer.isBuffer(data)) {
        throw new Error("Pacote inválido: não é Buffer.");
    }

    const longo = data[0] === 0x79 && data[1] === 0x79;

    // 78 78 + tamanho(1)  ou  79 79 + tamanho(2)
    const posProtocolo = longo ? 4 : 3;

    // cabeçalho + protocolo + serial(2) + crc(2) + fim(2)
    if (data.length < posProtocolo + 7) {
        throw new Error("Pacote muito pequeno.");
    }

    const protocol = data[posProtocolo];

    const result = {
        protocolo: hexByte(protocol),

        tamanho: data.length,

        cabecalho: longo ? "7979" : "7878",
    };

    // Número de série
    result.serial = data.subarray(
        data.length - 6,
        data.length - 4
    );

    const conteudo = data.subarray(
        posProtocolo + 1,
        data.length - 6
    );

    const decodificador = DECODIFICADORES[protocol];

    result.tipo = decodificador ? decodificador.tipo : "DESCONHECIDO";

    if (!decodificador?.semHex) {
        result.hex = data.toString("hex").toUpperCase();
    }

    decodificador?.decodificar?.(conteudo, result);

    return result;
}

module.exports = parsePacket;

module.exports.ALARMES = ALARMES;
module.exports.getAlarm = getAlarm;
module.exports.getAlarmDescription = getAlarmDescription;
module.exports.parseTerminalInformation = parseTerminalInformation;
