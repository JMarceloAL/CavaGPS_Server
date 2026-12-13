// tcp/commands.js
//
// Catálogo dos comandos que o servidor pode mandar ao rastreador pela
// conexão TCP (pacote 0x80) e leitura das respostas.
//
// São os mesmos comandos de texto do manual do J16 (os que se mandam
// por SMS). Só os comandos desta lista podem ser enviados — nunca texto
// livre. Ficam DE FORA, de propósito:
//
//   SERVER,...  troca o IP/porta: o rastreador sai deste servidor
//   APN,...     APN errado = rastreador sem internet
//   FORMAT      volta ao padrão de fábrica (desfaz SENALM, TIMER...)
//   CENTER/SOS  números de telefone
//   777# / SZCS escuta do microfone / atendimento automático
//   CXCS#...    o J16 não responde pelo TCP (testado em 12/10/2026)
//   GMT,...     muda o fuso; em alguns modelos afeta o horário dos
//               pacotes e o servidor passaria a descartar tudo como
//               "atrasado"
//
// Cada parâmetro tem faixa fixa (do manual): valores fora dela são
// recusados antes de chegar ao aparelho.

const MODO_ALARME_3 = "0 = só GPRS, 1 = SMS+GPRS, 2 = GPRS+SMS+ligação";
const MODO_ALARME_2 = "0 = só GPRS, 1 = SMS+GPRS";

function inteiro(nome, rotulo, min, max, padrao, ajuda) {
    return { nome, rotulo, tipo: "inteiro", min, max, padrao, ajuda };
}

const CATALOGO = [
    // ---------------------------------------------------------------
    // CONSULTAS (não mudam nada no aparelho)
    // ---------------------------------------------------------------
    { id: "PARAM", grupo: "consulta", titulo: "Parâmetros gerais", texto: "PARAM#" },
    { id: "STATUS", grupo: "consulta", titulo: "Status (bateria, GSM, GPS)", texto: "STATUS#" },
    { id: "TIMER", grupo: "consulta", titulo: "Intervalo de envio do GPS", texto: "TIMER#" },
    { id: "HBT", grupo: "consulta", titulo: "Intervalo do heartbeat", texto: "HBT#" },
    { id: "SENALM", grupo: "consulta", titulo: "Alarme de vibração", texto: "SENALM#" },
    { id: "POWERALM", grupo: "consulta", titulo: "Alarme de corte de alimentação", texto: "POWERALM#" },
    { id: "BATALM", grupo: "consulta", titulo: "Alarme de bateria baixa", texto: "BATALM#" },
    { id: "MOVING", grupo: "consulta", titulo: "Alarme de deslocamento", texto: "MOVING#" },
    { id: "SPEED", grupo: "consulta", titulo: "Alarme de velocidade (aparelho)", texto: "SPEED#" },
    { id: "ACCALM", grupo: "consulta", titulo: "Alarme de ignição ligada", texto: "ACCALM#" },
    { id: "ACCOFFALM", grupo: "consulta", titulo: "Alarme de ignição desligada", texto: "ACCOFFALM#" },
    { id: "RELAY", grupo: "consulta", titulo: "Estado do relé (bloqueio)", texto: "RELAY#" },
    { id: "GMT", grupo: "consulta", titulo: "Fuso horário", texto: "GMT#" },
    { id: "SERVER", grupo: "consulta", titulo: "Servidor configurado", texto: "SERVER#" },
    { id: "URL", grupo: "consulta", titulo: "Link de localização", texto: "URL#" },

    // ---------------------------------------------------------------
    // CONFIGURAÇÃO
    // ---------------------------------------------------------------
    {
        id: "TIMER_DEFINIR",
        grupo: "configuracao",
        titulo: "Definir intervalo de envio do GPS",
        parametros: [
            inteiro("accOn", "Com ignição ligada (s)", 5, 60, 10),
            inteiro("accOff", "Com ignição desligada (s)", 5, 1800, 10,
                "Sem o fio do ACC ligado, o rastreador usa sempre este valor."),
        ],
        montar: (p) => `TIMER,${p.accOn},${p.accOff}#`,
    },
    {
        id: "HBT_DEFINIR",
        grupo: "configuracao",
        titulo: "Definir intervalo do heartbeat",
        parametros: [
            inteiro("accOn", "Com ignição ligada (s)", 60, 300, 180),
            inteiro("accOff", "Com ignição desligada (min)", 60, 300, 60),
        ],
        montar: (p) => `HBT,${p.accOn},${p.accOff}#`,
    },
    {
        id: "SENALM_LIGAR",
        grupo: "configuracao",
        titulo: "Ligar alarme de vibração",
        descricao: "O servidor usa este alarme para confirmar o início das rotas.",
        parametros: [inteiro("modo", "Forma de aviso", 0, 2, 0, MODO_ALARME_3)],
        montar: (p) => `SENALM,ON,${p.modo}#`,
    },
    { id: "SENALM_DESLIGAR", grupo: "configuracao", titulo: "Desligar alarme de vibração", texto: "SENALM,OFF#" },
    {
        id: "POWERALM_LIGAR",
        grupo: "configuracao",
        titulo: "Ligar alarme de corte de alimentação",
        parametros: [
            inteiro("modo", "Forma de aviso", 0, 2, 0, MODO_ALARME_3),
            inteiro("deteccao", "Tempo para detectar o corte (s)", 2, 60, 10),
            inteiro("recarga", "Tempo mínimo de carga (s)", 1, 3600, 10),
        ],
        montar: (p) => `POWERALM,ON,${p.modo},${p.deteccao},${p.recarga}#`,
    },
    { id: "POWERALM_DESLIGAR", grupo: "configuracao", titulo: "Desligar alarme de corte de alimentação", texto: "POWERALM,OFF#" },
    {
        id: "BATALM_LIGAR",
        grupo: "configuracao",
        titulo: "Ligar alarme de bateria baixa",
        parametros: [inteiro("modo", "Forma de aviso", 0, 1, 0, MODO_ALARME_2)],
        montar: (p) => `BATALM,ON,${p.modo}#`,
    },
    { id: "BATALM_DESLIGAR", grupo: "configuracao", titulo: "Desligar alarme de bateria baixa", texto: "BATALM,OFF#" },
    {
        id: "MOVING_LIGAR",
        grupo: "configuracao",
        titulo: "Ligar alarme de deslocamento",
        parametros: [
            inteiro("raio", "Raio (m)", 100, 1000, 200),
            inteiro("modo", "Forma de aviso", 0, 2, 0, MODO_ALARME_3),
        ],
        montar: (p) => `MOVING,ON,${p.raio},${p.modo}#`,
    },
    { id: "MOVING_DESLIGAR", grupo: "configuracao", titulo: "Desligar alarme de deslocamento", texto: "MOVING,OFF#" },
    {
        id: "SPEED_LIGAR",
        grupo: "configuracao",
        titulo: "Ligar alarme de velocidade no aparelho",
        parametros: [
            inteiro("tempo", "Tempo acima do limite (s)", 5, 600, 10),
            inteiro("velocidade", "Limite (km/h)", 1, 255, 100),
            inteiro("modo", "Forma de aviso", 0, 1, 0, MODO_ALARME_2),
        ],
        montar: (p) => `SPEED,ON,${p.tempo},${p.velocidade},${p.modo}#`,
    },
    { id: "SPEED_DESLIGAR", grupo: "configuracao", titulo: "Desligar alarme de velocidade no aparelho", texto: "SPEED,OFF#" },
    {
        id: "ACCALM_LIGAR",
        grupo: "configuracao",
        titulo: "Ligar alarme de ignição ligada",
        descricao: "Só funciona com o fio laranja (ACC) ligado.",
        parametros: [inteiro("modo", "Forma de aviso", 0, 3, 0, "0 = só GPRS, 1 = GPRS+SMS, 2 = GPRS+ligação, 3 = todos")],
        montar: (p) => `ACCALM,ON,${p.modo}#`,
    },
    { id: "ACCALM_DESLIGAR", grupo: "configuracao", titulo: "Desligar alarme de ignição ligada", texto: "ACCALM,OFF#" },
    {
        id: "ACCOFFALM_LIGAR",
        grupo: "configuracao",
        titulo: "Ligar alarme de ignição desligada",
        descricao: "Só funciona com o fio laranja (ACC) ligado.",
        parametros: [inteiro("modo", "Forma de aviso", 0, 3, 0, "0 = só GPRS, 1 = GPRS+SMS, 2 = GPRS+ligação, 3 = todos")],
        montar: (p) => `ACCOFFALM,ON,${p.modo}#`,
    },
    { id: "ACCOFFALM_DESLIGAR", grupo: "configuracao", titulo: "Desligar alarme de ignição desligada", texto: "ACCOFFALM,OFF#" },

    // ---------------------------------------------------------------
    // CONTROLE
    // ---------------------------------------------------------------
    {
        id: "RESET",
        grupo: "controle",
        titulo: "Reiniciar o rastreador",
        descricao: "A conexão cai e volta em seguida.",
        texto: "RESET#",
        perigoso: true,
    },
    {
        id: "RELAY_CORTAR",
        grupo: "controle",
        titulo: "Bloquear veículo (cortar combustível)",
        descricao: "Exige o relé instalado. Recusado com o veículo em movimento.",
        texto: "RELAY,1#",
        perigoso: true,
        exigeParado: true,
    },
    {
        id: "RELAY_RESTAURAR",
        grupo: "controle",
        titulo: "Desbloquear veículo",
        texto: "RELAY,0#",
        perigoso: true,
    },
];

const POR_ID = new Map(CATALOGO.map((item) => [item.id, item]));

/** Versão do catálogo que pode ir para a página (sem funções). */
function listarCatalogo() {
    return CATALOGO.map(({ montar, ...resto }) => ({
        ...resto,
        parametros: resto.parametros || [],
    }));
}

/**
 * Valida o pedido e monta o texto. Retorna { value: { item, texto,
 * parametros } } ou { error }.
 */
function montarComando(id, parametros = {}) {
    const item = POR_ID.get(String(id || ""));

    if (!item) {
        return { error: "Comando desconhecido." };
    }

    if (!item.parametros) {
        return { value: { item, texto: item.texto, parametros: {} } };
    }

    const valores = {};
    const origem = parametros && typeof parametros === "object" ? parametros : {};

    for (const parametro of item.parametros) {
        const bruto = origem[parametro.nome] ?? parametro.padrao;
        const numero = Number(bruto);

        if (
            bruto === "" ||
            bruto === null ||
            !Number.isInteger(numero) ||
            numero < parametro.min ||
            numero > parametro.max
        ) {
            return {
                error: `${parametro.rotulo}: use um número inteiro entre ${parametro.min} e ${parametro.max}.`,
            };
        }

        valores[parametro.nome] = numero;
    }

    return { value: { item, texto: item.montar(valores), parametros: valores } };
}

// =====================================================================
// LEITURA DAS RESPOSTAS
// =====================================================================
//
// O J16 real NÃO responde no formato do manual. Respostas reais
// (12/10/2026), que são as que valem:
//   PARAM#    -> IMEI:867...;ID:...;IMSI:724...;TIMER:5,5;SENDS:3;HBT:0,0;SOS:,,;
//                CENTER:,,;Sensorset:10,2,3,1;Defense time:10;TimeZone:W,3,0;
//   TIMER#    -> Timer:5,5;
//   HBT#      -> HBT:0,0;
//   SENALM#   -> SENALM:ON,GPRS+SMS+CALL;
//   STATUS#   -> Only battery:3.84V;GPRS:Link Up;NW Signal Level:strong;PPP_STATE:1;
//                GPS+BD:OFF;ACC:OFF;Defense:ON;PWRMD:2;
//   POWERALM# -> PowerAlm:ON,1,5,10;
//   MOVING#   -> Moving Switch:ON; Lat:S15.79; Lon:W47.88;Radius:100m;Alarm Type:0;
//   RELAY#    -> RELAY : RESUME ,state:0
//
// Os formatos do manual (Battery:4.23V;GSMSignal Level:25;..., TIMER ACC
// ON:30s,ACC OFF:300s, SENALM:ON,2...) continuam aceitos.
//
// Devolve { config, status }: `config` vai para deviceConfig (o que está
// configurado no aparelho), `status` para deviceStatus (leituras).

function onOff(valor) {
    return String(valor).toUpperCase() === "ON";
}

function numero(valor) {
    const n = Number(valor);

    return Number.isFinite(n) ? n : null;
}

/** Bateria de lítio: 3,5 V ≈ 0% e 4,2 V ≈ 100%. */
/** Forma de aviso: número (manual) ou texto (J16: "GPRS+SMS+CALL"). */
function modoAviso(valor) {
    if (valor === undefined || valor === null || valor === "") {
        return { modo: null, modoTexto: null };
    }

    if (/^\d$/.test(valor)) {
        return { modo: Number(valor), modoTexto: null };
    }

    const texto = String(valor).toUpperCase().replace(/\s+/g, "");
    const temSms = texto.includes("SMS");
    const temLigacao = texto.includes("CALL");

    return {
        modo: temLigacao ? 2 : temSms ? 1 : 0,
        modoTexto: texto,
    };
}

function percentualBateria(volts) {
    if (!Number.isFinite(volts)) {
        return null;
    }

    const percentual = ((volts - 3.5) / (4.2 - 3.5)) * 100;

    return Math.round(Math.min(100, Math.max(0, percentual)));
}

function interpretarResposta(texto) {
    const t = String(texto || "");
    const config = {};
    const status = {};

    // ---------------- STATUS# ----------------

    const bateria = t.match(/Battery\s*:\s*([\d.]+)\s*V/i);

    if (bateria) {
        const volts = numero(bateria[1]);

        status.batteryVolts = volts;
        status.batteryPercent = percentualBateria(volts);
        status.batteryUpdatedAt = new Date().toISOString();
    }

    const sinal = t.match(/GSM\s*Signal\s*Level\s*:\s*(\d+)/i);

    if (sinal) {
        // CSQ: 0 a 31 (quanto maior, melhor).
        status.gsmSignal = numero(sinal[1]);
    }

    // J16: "NW Signal Level:strong" (texto, não número).
    const sinalTexto = t.match(/NW\s*Signal\s*Level\s*:\s*([^;]+)/i);

    if (sinalTexto) {
        status.gsmSignalText = sinalTexto[1].trim();
    }

    if (bateria) {
        // J16: "Only battery:3.84V" — pode indicar que está só na bateria
        // interna (sem alimentação do veículo).
        status.batteryOnly = /Only\s*battery/i.test(t);
    }

    if (bateria || sinal || sinalTexto) {
        const acc = t.match(/\bACC\s*:\s*(ON|OFF)/i);
        const gps = t.match(/\bGPS(?:\+BD)?\s*:\s*(ON|OFF)/i);
        const gprs = t.match(/\bGPRS\s*:\s*([^;]+)/i);
        const defesa = t.match(/Defense\s*:\s*(ON|OFF)/i);
        const modoEnergia = t.match(/PWRMD\s*:\s*(\d+)/i);

        config.status = {
            acc: acc ? onOff(acc[1]) : null,
            gps: gps ? onOff(gps[1]) : null,
            gprs: gprs ? gprs[1].trim() : null,
            defesa: defesa ? onOff(defesa[1]) : null,
            modoEnergia: modoEnergia ? numero(modoEnergia[1]) : null,
        };
    }

    // ---------------- PARAM# ----------------

    const timerParam = t.match(/TIMER\s*:\s*(\d+)\s*,\s*(\d+)/i);

    if (timerParam) {
        config.timer = { accOnSeg: numero(timerParam[1]), accOffSeg: numero(timerParam[2]) };
    }

    const hbtParam = t.match(/HBT\s*:\s*(\d+)\s*(Sec|S|Min|M)?\s*(?:;|$)/i);

    if (hbtParam) {
        config.hbtParam = { valor: numero(hbtParam[1]), unidade: hbtParam[2] || null };
    }

    // J16: "HBT:0,0;" (ACC ON em segundos, ACC OFF em minutos; 0 = padrão
    // do aparelho — na prática ele manda heartbeat a cada ~30 s).
    const hbtPar = t.match(/HBT\s*:\s*(\d+)\s*,\s*(\d+)/i);

    if (hbtPar) {
        config.hbt = { accOnSeg: numero(hbtPar[1]), accOffMin: numero(hbtPar[2]) };
    }

    const imsi = t.match(/IMSI\s*:\s*(\d+)/i);

    if (imsi) {
        config.chip = { imsi: imsi[1] };
    }

    const fuso = t.match(/TimeZone\s*:\s*([EW])\s*,\s*(\d+)\s*,\s*(\d+)/i);

    if (fuso) {
        const minutos = (numero(fuso[2]) * 60 + numero(fuso[3])) * (fuso[1].toUpperCase() === "W" ? -1 : 1);

        config.fusoSms = { texto: `${fuso[1].toUpperCase()},${fuso[2]},${fuso[3]}`, minutos };
    }

    const sos = t.match(/\bSOS\s*:\s*([^;]*)/i);
    const center = t.match(/\bCENTER\s*:\s*([^;]*)/i);

    if (sos || center) {
        const numeros = (m) => (m ? m[1].split(",").map((n) => n.trim()).filter(Boolean) : []);

        // Sem números cadastrados, o rastreador não tem para quem mandar
        // SMS nem ligar, mesmo com o alarme em "GPRS+SMS+CALL".
        config.telefones = { sos: numeros(sos).length, center: numeros(center).length };
    }

    const sensor = t.match(/Sensorset\s*:\s*([\d,]+)/i);

    if (sensor) {
        config.sensor = { valores: sensor[1] };
    }

    const tempoDefesa = t.match(/Defense\s*time\s*:\s*(\d+)/i);

    if (tempoDefesa) {
        config.defesaTempo = numero(tempoDefesa[1]);
    }

    // O manual escreve "SNEDS" no exemplo do PARAM#.
    const sends = t.match(/S(?:EN|NE)DS\s*:\s*(\d+)/i);

    if (sends) {
        config.sends = numero(sends[1]);
    }

    const defesaParam = t.match(/Defense\s*:\s*(\d+)/i);

    if (defesaParam) {
        config.defesaModo = numero(defesaParam[1]);
    }

    // ---------------- TIMER# / HBT# ----------------

    const timer = t.match(/TIMER\s*ACC\s*ON\s*:\s*(\d+)\s*s?\s*,\s*ACC\s*OFF\s*:\s*(\d+)/i);

    if (timer) {
        config.timer = { accOnSeg: numero(timer[1]), accOffSeg: numero(timer[2]) };
    }

    const hbt = t.match(/HBT\s*ACC\s*ON\s*:\s*(\d+)\s*s?\s*,\s*ACC\s*OFF\s*:\s*(\d+)/i);

    if (hbt) {
        // Pelo manual, o valor de ACC OFF é em MINUTOS (60-300), mesmo
        // que a resposta de exemplo mostre "s".
        config.hbt = { accOnSeg: numero(hbt[1]), accOffMin: numero(hbt[2]) };
    }

    // ---------------- ALARMES ----------------

    const senalm = t.match(/SENALM\s*:\s*(ON|OFF)(?:\s*,\s*([^;]+))?/i);

    if (senalm) {
        config.vibracao = { ligado: onOff(senalm[1]), ...modoAviso(senalm[2]?.trim()) };
    }

    const poweralm = t.match(/POWERALM\s*:\s*(ON|OFF)(?:\s*,\s*(\d)\s*,\s*(\d+)\s*,\s*(\d+))?/i);

    if (poweralm) {
        config.corteEnergia = {
            ligado: onOff(poweralm[1]),
            modo: numero(poweralm[2]),
            deteccaoSeg: numero(poweralm[3]),
            recargaSeg: numero(poweralm[4]),
        };
    }

    const batalm = t.match(/BATALM\s*:\s*(ON|OFF)(?:\s*,\s*([^;]+))?/i);

    if (batalm) {
        config.bateriaBaixa = { ligado: onOff(batalm[1]), ...modoAviso(batalm[2]?.trim()) };
    }

    const moving = t.match(/MOVING\s*:\s*(ON|OFF)(?:\s*,\s*(\d+)\s*,\s*(\d))?/i);

    if (moving) {
        config.deslocamento = { ligado: onOff(moving[1]), raioM: numero(moving[2]), modo: numero(moving[3]) };
    }

    // J16: "Moving Switch:ON; Lat:S15.79; Lon:W47.88;Radius:100m;Alarm Type:0;"
    const movingJ16 = t.match(/Moving\s*Switch\s*:\s*(ON|OFF)/i);

    if (movingJ16) {
        const raio = t.match(/Radius\s*:\s*(\d+)/i);
        const tipo = t.match(/Alarm\s*Type\s*:\s*(\d)/i);

        config.deslocamento = {
            ligado: onOff(movingJ16[1]),
            raioM: raio ? numero(raio[1]) : null,
            modo: tipo ? numero(tipo[1]) : null,
        };
    }

    const speed = t.match(/SPEED\s*:\s*(ON|OFF)(?:\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d))?/i);

    if (speed) {
        config.excessoVelocidade = {
            ligado: onOff(speed[1]),
            tempoSeg: numero(speed[2]),
            limiteKmh: numero(speed[3]),
            modo: numero(speed[4]),
        };
    }

    // "ACCALM:3,OK" (ligado no modo 3) / "ACCALM,OFF OK"
    const accalm = t.match(/(?:^|[^F])ACCALM\s*[:,]\s*(\d|OFF)/i);

    if (accalm) {
        config.alarmeIgnicaoLigada = accalm[1].toUpperCase() === "OFF"
            ? { ligado: false, modo: null }
            : { ligado: true, modo: numero(accalm[1]) };
    }

    const accoffalm = t.match(/ACCOFFALM\s*[:,]\s*(\d|OFF)/i);

    if (accoffalm) {
        config.alarmeIgnicaoDesligada = accoffalm[1].toUpperCase() === "OFF"
            ? { ligado: false, modo: null }
            : { ligado: true, modo: numero(accoffalm[1]) };
    }

    // ---------------- RELÉ, FUSO, SONO, SERVIDOR ----------------

    // "RELAY:0" / "RELAY 1 OK" (manual) ou "RELAY : RESUME ,state:0" (J16).
    const relay =
        t.match(/RELAY\b[^;]*?state\s*:\s*(\d)/i) ||
        t.match(/RELAY\s*[: ]\s*(\d)/i);

    if (relay) {
        config.rele = { cortado: relay[1] === "1" };
    }

    const gmt = t.match(/GMT\s*:\s*([EW])\s*,\s*(\d+)\s*,\s*(\d+)/i);

    if (gmt) {
        const minutos = (numero(gmt[2]) * 60 + numero(gmt[3])) * (gmt[1].toUpperCase() === "W" ? -1 : 1);

        config.fusoSms = { texto: `${gmt[1].toUpperCase()},${gmt[2]},${gmt[3]}`, minutos };
    }

    const sono = t.match(/SLPDISCONNECT\s*=\s*(\d)/i);

    if (sono) {
        config.sonoDesconecta = sono[1] === "1";
    }

    const servidor = t.match(/SERVER\s*:\s*(\d)\s*,\s*([^,\s]+)\s*,\s*(\d+)/i);

    if (servidor) {
        config.servidor = { tipo: servidor[1] === "1" ? "dominio" : "ip", endereco: servidor[2], porta: numero(servidor[3]) };
    }

    return { config, status };
}

module.exports = {
    CATALOGO,
    listarCatalogo,
    montarComando,
    interpretarResposta,
    percentualBateria,
};
