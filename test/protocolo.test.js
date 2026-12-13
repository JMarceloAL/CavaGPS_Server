// test/protocolo.test.js
//
// Testes da camada de protocolo: CRC, montagem de pacotes, separação do
// fluxo TCP (frameDecoder) e parser. Rodar com `npm test` (node:test,
// sem dependências).
//
// Os exemplos "da especificação" são os pacotes de exemplo do documento
// do protocolo GT06. Para acrescentar pacotes REAIS do J16, copie o hex
// de data/raw/<imei>/<dia>.log.

const test = require("node:test");
const assert = require("node:assert/strict");

const { crc16itu } = require("../utils/crc");
const { buildPacket, buildAck, buildTimeResponse, buildCommand } = require("../utils/response");
const FrameDecoder = require("../tcp/frameDecoder");
const parsePacket = require("../parser");

const hex = (texto) => Buffer.from(texto.replace(/\s+/g, ""), "hex");

// Exemplo de LOGIN da especificação GT06 (CRC 8CDD conferido).
const LOGIN_SPEC = hex("78 78 0D 01 01 23 45 67 89 01 23 45 00 01 8C DD 0D 0A");

// Conteúdo do exemplo de GPS da especificação, com o CRC calculado.
const GPS_SPEC = buildPacket(
    0x12,
    hex("0B 08 1D 11 2E 10 CC 02 7A C7 EB 0C 46 58 49 00 14 8F 01 CC 00 28 7D 00 1F B8"),
    hex("00 03")
);

function serial(n) {
    const buffer = Buffer.alloc(2);
    buffer.writeUInt16BE(n, 0);
    return buffer;
}

function blocoGps({ ano = 26, mes = 10, dia = 12, hora = 12, min = 0, seg = 0, lat = 15.79, lon = 47.88, vel = 40, curso = 90, valido = true } = {}) {
    const b = Buffer.alloc(18);
    b.set([ano, mes, dia, hora, min, seg], 0);
    b[6] = 0xC0 | 9;
    b.writeUInt32BE(Math.round(lat * 1800000), 7);
    b.writeUInt32BE(Math.round(lon * 1800000), 11);
    b[15] = vel;
    b.writeUInt16BE((valido ? 0x1000 : 0) | curso, 16);
    return b;
}

// ---------------------------------------------------------------------
// CRC e montagem
// ---------------------------------------------------------------------

test("CRC confere com o exemplo de LOGIN da especificação", () => {
    const crc = crc16itu(LOGIN_SPEC.subarray(2, LOGIN_SPEC.length - 4));

    assert.equal(crc, 0x8CDD);
});

test("ACK de login igual ao exemplo da especificação", () => {
    assert.equal(
        buildAck(0x01, serial(1)).toString("hex").toUpperCase(),
        "787805010001D9DC0D0A"
    );
});

test("resposta de hora leva a hora UTC", () => {
    const pacote = buildTimeResponse(serial(5), new Date(Date.UTC(2026, 9, 12, 15, 4, 5)));

    assert.equal(pacote[3], 0x8A);
    assert.deepEqual([...pacote.subarray(4, 10)], [26, 10, 12, 15, 4, 5]);
});

test("pacote grande usa cabeçalho 79 79", () => {
    const pacote = buildPacket(0x94, Buffer.alloc(300));

    assert.equal(pacote.readUInt16BE(0), 0x7979);
    assert.equal(pacote.readUInt16BE(2), 1 + 300 + 2 + 2);
});

test("comando 0x80 leva tamanho, flag e texto", () => {
    const pacote = buildCommand("STATUS#", 0x01020304, serial(9));

    assert.equal(pacote[3], 0x80);
    assert.equal(pacote[4], 4 + 7);
    assert.equal(pacote.readUInt32BE(5), 0x01020304);
    assert.equal(pacote.subarray(9, 16).toString("ascii"), "STATUS#");
});

// ---------------------------------------------------------------------
// frameDecoder
// ---------------------------------------------------------------------

test("separa pacotes grudados num mesmo chunk", () => {
    const decoder = new FrameDecoder();
    const { pacotes, descartados } = decoder.push(Buffer.concat([LOGIN_SPEC, GPS_SPEC, LOGIN_SPEC]));

    assert.equal(pacotes.length, 3);
    assert.equal(descartados.length, 0);
    assert.ok(pacotes.every((p) => p.crcValido));
});

test("junta pacote partido em vários chunks", () => {
    const decoder = new FrameDecoder();
    const recebidos = [];

    for (let i = 0; i < GPS_SPEC.length; i += 7) {
        recebidos.push(...decoder.push(GPS_SPEC.subarray(i, i + 7)).pacotes);
    }

    assert.equal(recebidos.length, 1);
    assert.deepEqual(recebidos[0].frame, GPS_SPEC);
});

test("descarta lixo antes do pacote e ressincroniza", () => {
    const decoder = new FrameDecoder();
    const { pacotes, descartados } = decoder.push(
        Buffer.concat([hex("00 11 78 78 FF 22"), LOGIN_SPEC])
    );

    assert.equal(pacotes.length, 1);
    assert.deepEqual(pacotes[0].frame, LOGIN_SPEC);
    assert.ok(descartados.length > 0);
});

test("cabeçalho falso com tamanho grande não segura o pacote real", () => {
    const decoder = new FrameDecoder();

    // "78 78 FF": parece um pacote de 260 bytes que nunca vai chegar.
    const { pacotes } = decoder.push(Buffer.concat([hex("78 78 FF 01 02"), LOGIN_SPEC, GPS_SPEC]));

    assert.equal(pacotes.length, 2);
    assert.deepEqual(pacotes[0].frame, LOGIN_SPEC);
    assert.equal(decoder.pendentes, 0);
});

test("pacote real incompleto continua esperando o resto", () => {
    const decoder = new FrameDecoder();

    assert.equal(decoder.push(GPS_SPEC.subarray(0, 20)).pacotes.length, 0);
    assert.equal(decoder.pendentes, 20);
    assert.equal(decoder.push(GPS_SPEC.subarray(20)).pacotes.length, 1);
});

test("marca CRC inválido", () => {
    const corrompido = Buffer.from(GPS_SPEC);
    corrompido[10] ^= 0xFF;

    const { pacotes } = new FrameDecoder().push(corrompido);

    assert.equal(pacotes.length, 1);
    assert.equal(pacotes[0].crcValido, false);
});

test("aceita cabeçalho 79 79 com tamanho de 2 bytes", () => {
    const pacote = buildPacket(0x94, Buffer.concat([Buffer.from([0x00]), hex("04 D2")]), serial(3));
    const { pacotes } = new FrameDecoder().push(pacote);

    assert.equal(pacotes.length, 1);
    assert.equal(pacotes[0].crcValido, true);
});

// ---------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------

test("LOGIN: IMEI", () => {
    const info = parsePacket(LOGIN_SPEC);

    assert.equal(info.tipo, "LOGIN");
    assert.equal(info.imei, "0123456789012345");
    assert.equal(info.serial.toString("hex"), "0001");
});

test("LOGIN com tipo do aparelho e fuso (GMT-3)", () => {
    // fuso: 300 (3:00) << 4, bit 3 = oeste
    const fuso = Buffer.alloc(2);
    fuso.writeUInt16BE((300 << 4) | 0x08, 0);

    const pacote = buildPacket(0x01, Buffer.concat([hex("0123456789012345"), hex("3639"), fuso]), serial(1));
    const info = parsePacket(pacote);

    assert.equal(info.imei, "0123456789012345");
    assert.equal(info.tipoDispositivo, "3639");
    assert.deepEqual(info.fusoHorario, { minutos: -180, texto: "GMT-3:00" });
});

test("GPS 0x12 da especificação: posição, velocidade, curso e LBS", () => {
    const info = parsePacket(GPS_SPEC);

    assert.equal(info.tipo, "GPS");
    assert.equal(info.dataUTC, "2011-08-29 17:46:16");
    assert.equal(info.satelites, 12);
    assert.equal(info.gpsValido, true);
    assert.equal(info.curso, 0x08F);
    assert.equal(info.velocidade, 0);
    assert.ok(Math.abs(info.latitude - -23.111668) < 1e-5);
    assert.ok(Math.abs(info.longitude - -114.409285) < 1e-5);
    assert.deepEqual(info.lbs, { mcc: 460, mnc: 0, lac: 0x287D, cellId: 0x001FB8 });
});

test("GPS 0x22: ACC, modo de envio e reenvio", () => {
    const conteudo = Buffer.concat([
        blocoGps(),
        hex("02D4 05 1234 00ABCD"), // LBS: MCC 724, MNC 5
        hex("00 00 01"), // ACC desligado, modo 0, REENVIO
    ]);

    const info = parsePacket(buildPacket(0x22, conteudo, serial(2)));

    assert.equal(info.tipo, "GPS");
    assert.equal(info.lbs.mcc, 724);
    assert.equal(info.accLigado, false);
    assert.equal(info.reenvio, true);
});

test("HEARTBEAT: status, tensão e GSM com descrição", () => {
    const info = parsePacket(buildPacket(0x13, hex("05 06 04 00 02"), serial(4)));

    assert.equal(info.tipo, "HEARTBEAT");
    assert.equal(info.status, 0x05);
    assert.equal(info.terminal.energiaExterna, true);
    assert.equal(info.terminal.defesaAtivada, true);
    assert.equal(info.nivelVoltagem, 6);
    assert.equal(info.nivelVoltagemDescricao, "Muito alta");
    assert.equal(info.nivelGsmDescricao, "Forte");
});

function pacoteAlarme(codigo) {
    const conteudo = Buffer.concat([
        blocoGps(),
        hex("08 02D4 05 1234 00ABCD"), // tamanho LBS + LBS
        hex("44 05 03"), // terminal, tensão, GSM
        Buffer.from([codigo, 0x02]), // alarme, idioma
    ]);

    return buildPacket(0x16, conteudo, serial(7));
}

test("ALARME 0x03 = vibração (movimento)", () => {
    const info = parsePacket(pacoteAlarme(0x03));

    assert.equal(info.tipo, "ALARME");
    assert.equal(info.alarme, "SHOCK");
    assert.equal(info.alarmeMovimento, true);
    assert.equal(info.lbs.mcc, 724);
    assert.equal(info.nivelVoltagem, 5);
});

test("ALARME 0x09 = deslocamento; 0x00 = normal; desconhecido marcado", () => {
    assert.equal(parsePacket(pacoteAlarme(0x09)).alarme, "MOVEMENT");
    assert.equal(parsePacket(pacoteAlarme(0x00)).alarme, "NORMAL");

    const desconhecido = parsePacket(pacoteAlarme(0x77));

    assert.equal(desconhecido.alarme, "UNKNOWN");
    assert.equal(desconhecido.alarmeConhecido, false);
});

test("ALARME 0x26 usa o mesmo layout do 0x16", () => {
    const pacote = Buffer.from(pacoteAlarme(0x01));
    pacote[3] = 0x26;

    const info = parsePacket(pacote);

    assert.equal(info.tipo, "ALARME");
    assert.equal(info.alarme, "SOS");
});

test("RESPOSTA 0x15: flag e texto", () => {
    const texto = Buffer.from("Battery:4.10V;GSMSignal Level:20;", "ascii");
    const flag = Buffer.alloc(4);
    flag.writeUInt32BE(1234, 0);

    const conteudo = Buffer.concat([Buffer.from([4 + texto.length]), flag, texto, hex("0002")]);
    const info = parsePacket(buildPacket(0x15, conteudo, serial(8)));

    assert.equal(info.tipo, "RESPOSTA_COMANDO");
    assert.equal(info.flagServidor, 1234);
    assert.equal(info.resposta, "Battery:4.10V;GSMSignal Level:20;");
});

test("RESPOSTA 0x21 (79 79): flag e texto ASCII", () => {
    const flag = Buffer.alloc(4);
    flag.writeUInt32BE(99, 0);

    const conteudo = Buffer.concat([flag, Buffer.from([0x01]), Buffer.from("SENALM:ON,0", "ascii")]);
    const pacote = buildPacket(0x21, conteudo, serial(9));

    // Força o formato longo, como o rastreador manda.
    const longo = Buffer.concat([
        hex("7979"),
        Buffer.from([0x00]),
        pacote.subarray(2),
    ]);
    const corpo = longo.subarray(2, longo.length - 4);
    longo.writeUInt16BE(crc16itu(corpo), longo.length - 4);

    const info = parsePacket(longo);

    assert.equal(info.cabecalho, "7979");
    assert.equal(info.flagServidor, 99);
    assert.equal(info.resposta, "SENALM:ON,0");
});

test("INFORMACAO 0x94: tensão externa", () => {
    const pacote = buildPacket(0x94, hex("00 04D2"), serial(3));
    const info = parsePacket(pacote);

    assert.equal(info.tipo, "INFORMACAO");
    assert.equal(info.tensaoExterna, 12.34);
});

test("protocolo desconhecido não quebra o parser", () => {
    const info = parsePacket(buildPacket(0x2C, hex("AABBCC"), serial(1)));

    assert.equal(info.tipo, "DESCONHECIDO");
    assert.equal(info.protocolo, "0x2C");
    assert.ok(info.hex.startsWith("7878"));
});
