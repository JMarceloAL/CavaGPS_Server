// test/comandos.test.js
//
// Catálogo de comandos (validação dos parâmetros) e leitura das
// respostas do J16, com os exemplos do manual.

const test = require("node:test");
const assert = require("node:assert/strict");

const { montarComando, interpretarResposta, listarCatalogo } = require("../tcp/commands");

test("comandos perigosos de configuração não existem no catálogo", () => {
    const ids = listarCatalogo().map((item) => item.id);

    for (const proibido of ["SERVER_DEFINIR", "APN_DEFINIR", "FORMAT", "GMT_DEFINIR", "SOS", "CENTER"]) {
        assert.ok(!ids.includes(proibido), proibido);
    }

    assert.equal(montarComando("FORMAT").error, "Comando desconhecido.");
});

test("monta comando com parâmetros dentro da faixa do manual", () => {
    assert.equal(montarComando("TIMER_DEFINIR", { accOn: 10, accOff: 30 }).value.texto, "TIMER,10,30#");
    assert.equal(montarComando("SENALM_LIGAR", { modo: 0 }).value.texto, "SENALM,ON,0#");
    assert.equal(
        montarComando("POWERALM_LIGAR", { modo: 0, deteccao: 10, recarga: 10 }).value.texto,
        "POWERALM,ON,0,10,10#"
    );
    assert.equal(montarComando("STATUS").value.texto, "STATUS#");
});

test("recusa parâmetro fora da faixa ou não inteiro", () => {
    assert.ok(montarComando("TIMER_DEFINIR", { accOn: 4, accOff: 30 }).error);
    assert.ok(montarComando("TIMER_DEFINIR", { accOn: 10, accOff: 1801 }).error);
    assert.ok(montarComando("MOVING_LIGAR", { raio: "200;RESET#", modo: 0 }).error);
    assert.ok(montarComando("SPEED_LIGAR", { tempo: 10.5, velocidade: 100, modo: 0 }).error);
});

test("usa o padrão quando o parâmetro não vem", () => {
    assert.equal(montarComando("SENALM_LIGAR").value.texto, "SENALM,ON,0#");
});

test("STATUS#: bateria em volts e %, sinal GSM, ACC/GPS/defesa", () => {
    const { config, status } = interpretarResposta(
        "Battery:4.23V;GPRS:Offline;GSMSignal Level:25;ACC:OFF;GPS:OFF;Defense:ON;"
    );

    assert.equal(status.batteryVolts, 4.23);
    assert.equal(status.batteryPercent, 100);
    assert.equal(status.gsmSignal, 25);
    assert.deepEqual(config.status, { acc: false, gps: false, gprs: "Offline", defesa: true, modoEnergia: null });
});

test("PARAM#: TIMER, HBT, SENDS, defesa", () => {
    const { config } = interpretarResposta("IMEI:123456781911111;TIMER:10,3600;SNEDS:3;HBT:180Sec;Defense:2;");

    assert.deepEqual(config.timer, { accOnSeg: 10, accOffSeg: 3600 });
    assert.deepEqual(config.hbtParam, { valor: 180, unidade: "Sec" });
    assert.equal(config.defesaModo, 2);
});

test("TIMER# e HBT#", () => {
    assert.deepEqual(
        interpretarResposta("TIMER ACC ON:30s,ACC OFF:300s").config.timer,
        { accOnSeg: 30, accOffSeg: 300 }
    );

    assert.deepEqual(
        interpretarResposta("HBT ACC ON:180s,ACC OFF:180s").config.hbt,
        { accOnSeg: 180, accOffMin: 180 }
    );
});

test("respostas de alarmes", () => {
    assert.deepEqual(interpretarResposta("SENALM:ON,2").config.vibracao, { ligado: true, modo: 2, modoTexto: null });
    assert.deepEqual(interpretarResposta("SENALM:OFF").config.vibracao, { ligado: false, modo: null, modoTexto: null });
    assert.deepEqual(interpretarResposta("POWERALM:ON,2,10,10").config.corteEnergia, {
        ligado: true, modo: 2, deteccaoSeg: 10, recargaSeg: 10,
    });
    assert.deepEqual(interpretarResposta("MOVING:ON,1000,2").config.deslocamento, {
        ligado: true, raioM: 1000, modo: 2,
    });
    assert.deepEqual(interpretarResposta("SPEED:ON,10,120,1").config.excessoVelocidade, {
        ligado: true, tempoSeg: 10, limiteKmh: 120, modo: 1,
    });
    assert.deepEqual(interpretarResposta("ACCALM:3,OK").config.alarmeIgnicaoLigada, { ligado: true, modo: 3 });
    assert.deepEqual(interpretarResposta("ACCOFFALM,OFF OK").config.alarmeIgnicaoDesligada, { ligado: false, modo: null });
    assert.equal(interpretarResposta("ACCOFFALM:3,OK").config.alarmeIgnicaoLigada, undefined);
});

test("relé, fuso, modo de economia e servidor", () => {
    assert.deepEqual(interpretarResposta("RELAY:0").config.rele, { cortado: false });
    assert.deepEqual(interpretarResposta("RELAY 1 OK").config.rele, { cortado: true });
    assert.deepEqual(interpretarResposta("GMT:W,3,0").config.fusoSms, { texto: "W,3,0", minutos: -180 });
    assert.equal(interpretarResposta("READOK: SLPDISCONNECT=0").config.sonoDesconecta, false);
    assert.deepEqual(interpretarResposta("SERVER:0,154.23.114.25,8011,0").config.servidor, {
        tipo: "ip", endereco: "154.23.114.25", porta: 8011,
    });
});

test("texto sem nada conhecido não gera nada", () => {
    const { config, status } = interpretarResposta("OK");

    assert.deepEqual(config, {});
    assert.deepEqual(status, {});
});

// ---------------------------------------------------------------------
// Respostas REAIS do J16 (log bruto de 12/10/2026)
// ---------------------------------------------------------------------

test("J16 real: PARAM#", () => {
    const { config } = interpretarResposta(
        "IMEI:123456789012345;ID:56789012345;IMSI:724000000000001;TIMER:5,5;SENDS:3;HBT:0,0;SOS:,,;CENTER:,,;Sensorset:10,2,3,1;Defense time:10;TimeZone:W,3,0;"
    );

    assert.deepEqual(config.timer, { accOnSeg: 5, accOffSeg: 5 });
    assert.deepEqual(config.hbt, { accOnSeg: 0, accOffMin: 0 });
    assert.deepEqual(config.chip, { imsi: "724000000000001" });
    assert.deepEqual(config.fusoSms, { texto: "W,3,0", minutos: -180 });
    assert.deepEqual(config.telefones, { sos: 0, center: 0 });
    assert.equal(config.defesaTempo, 10);
});

test("J16 real: TIMER#, HBT#, SENALM#", () => {
    assert.deepEqual(interpretarResposta("Timer:5,5;").config.timer, { accOnSeg: 5, accOffSeg: 5 });
    assert.deepEqual(interpretarResposta("HBT:0,0;").config.hbt, { accOnSeg: 0, accOffMin: 0 });
    assert.deepEqual(interpretarResposta("SENALM:ON,GPRS+SMS+CALL;").config.vibracao, {
        ligado: true, modo: 2, modoTexto: "GPRS+SMS+CALL",
    });
});

test("J16 real: STATUS#", () => {
    const { config, status } = interpretarResposta(
        "Only battery:3.84V;GPRS:Link Up;NW Signal Level:strong;PPP_STATE:1;GPS+BD:OFF;ACC:OFF;Defense:ON;PWRMD:2;"
    );

    assert.equal(status.batteryVolts, 3.84);
    assert.equal(status.batteryPercent, 49);
    assert.equal(status.batteryOnly, true);
    assert.equal(status.gsmSignalText, "strong");
    assert.deepEqual(config.status, { acc: false, gps: false, gprs: "Link Up", defesa: true, modoEnergia: 2 });
});

test("J16 real: POWERALM#, MOVING#, RELAY#", () => {
    assert.deepEqual(interpretarResposta("PowerAlm:ON,1,5,10;").config.corteEnergia, {
        ligado: true, modo: 1, deteccaoSeg: 5, recargaSeg: 10,
    });
    assert.deepEqual(
        interpretarResposta("Moving Switch:ON; Lat:S15.793900; Lon:W47.882800;Radius:100m;Alarm Type:0;").config.deslocamento,
        { ligado: true, raioM: 100, modo: 0 }
    );
    assert.deepEqual(interpretarResposta("RELAY : RESUME ,state:0").config.rele, { cortado: false });
});

test("CXCS#SLPDISCONNECT saiu do catálogo (o J16 não responde)", () => {
    assert.equal(montarComando("SLPDISCONNECT").error, "Comando desconhecido.");
});
