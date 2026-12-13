// tcp/commandService.js
//
// Canal de comandos servidor -> rastreador, pela própria conexão TCP
// (pacote 0x80), sem gastar SMS.
//
// - Fila por rastreador: um comando por vez; o próximo só sai quando o
//   anterior responder ou passar do prazo. Rastreador offline = o
//   comando espera a próxima conexão (até expirar).
// - Cada comando leva uma "flag do servidor" (número único) que o
//   rastreador devolve na resposta (0x15 / 0x21): é assim que a resposta
//   é casada com o comando certo.
// - As respostas são interpretadas (tcp/commands.js) e atualizam
//   deviceConfig / deviceStatus.
// - Consultas automáticas: ao conectar, lê a configuração do aparelho
//   (PARAM, TIMER, HBT, SENALM) se a última leitura for antiga; e pede
//   STATUS# de tempos em tempos (bateria em volts e sinal GSM reais).
//
// Variáveis de ambiente:
//   COMANDOS_AUTOMATICOS=0         desliga as consultas automáticas
//   CONSULTA_STATUS_MINUTOS=30     intervalo do STATUS# (0 = nunca)
//   CONSULTA_CONFIG_HORAS=6        idade máxima da configuração lida
//   GT06_COMANDO_IDIOMA=1          acrescenta os 2 bytes de idioma no
//                                  0x80 (alguns modelos exigem)

const crypto = require("crypto");

const trackerStore = require("../data/trackerStore");
const rawLog = require("../data/rawLog");
const alertEngine = require("../alerts/alertEngine");

const { buildCommand } = require("../utils/response");
const { montarComando, interpretarResposta } = require("./commands");

const RESPOSTA_TIMEOUT_MS = 60 * 1000;
const PENDENTE_EXPIRA_MS = 24 * 60 * 60 * 1000;
const VERIFICACAO_MS = 60 * 1000;

const AUTOMATICOS = process.env.COMANDOS_AUTOMATICOS !== "0";

const STATUS_INTERVALO_MS =
    Math.max(0, parseInt(process.env.CONSULTA_STATUS_MINUTOS ?? "30", 10) || 0) * 60 * 1000;

const CONFIG_IDADE_MAX_MS =
    Math.max(1, parseInt(process.env.CONSULTA_CONFIG_HORAS ?? "6", 10) || 6) * 60 * 60 * 1000;

const COM_IDIOMA = process.env.GT06_COMANDO_IDIOMA === "1";

// Consultas automáticas ficam pausadas depois de N seguidas sem
// resposta (o aparelho pode não aceitar comandos pelo TCP).
const MAX_AUTOMATICOS_SEM_RESPOSTA = 3;
const PAUSA_AUTOMATICOS_MS = 24 * 60 * 60 * 1000;

// Bloqueio só com o veículo parado: posição recente acima disso recusa.
const VELOCIDADE_MAX_BLOQUEIO_KMH = 20;
const POSICAO_RECENTE_MS = 2 * 60 * 1000;

const CONSULTAS_DE_CONFIG = ["PARAM", "TIMER", "HBT", "SENALM"];

let realtime = null;
let verificacaoTimer = null;

// imei -> timer do prazo de resposta do comando em andamento
const prazos = new Map();

// imei -> horário (ms) do último STATUS# automático
const ultimoStatus = new Map();

let proximaFlag = crypto.randomInt(1, 0x7FFFFFFF);

function novaFlag() {
    proximaFlag = (proximaFlag % 0x7FFFFFFF) + 1;
    return proximaFlag;
}

function terminal(mensagem) {
    console.log(mensagem);
    realtime?.broadcastTerminal(mensagem);
}

function attachRealtime(rt) {
    realtime = rt;
}

function publico(comando) {
    return { ...comando };
}

/** Avisa os clientes WebSocket (app e monitor) de cada mudança de status. */
function notificar(imei, comando) {
    realtime?.broadcastCommand?.(imei, publico(comando));
}

// =====================================================================
// FILA
// =====================================================================

/**
 * Coloca um comando na fila. `opcoes`: { solicitante, origem }.
 * Retorna { value: comando } ou { error, notFound? }.
 */
function enfileirar(imei, comandoId, parametros = {}, opcoes = {}) {
    const lista = trackerStore.getCommandList(imei);

    if (!lista) {
        return { error: "Tracker não encontrado", notFound: true };
    }

    const montado = montarComando(comandoId, parametros);

    if (montado.error) {
        return { error: montado.error };
    }

    const { item, texto } = montado.value;

    if (item.exigeParado) {
        const gps = trackerStore.getTracker(imei)?.gps;
        const idade = Date.now() - trackerStore.gpsTimeMs(gps);
        const velocidade = Number(gps?.velocidade);

        if (
            Number.isFinite(idade) &&
            idade <= POSICAO_RECENTE_MS &&
            Number.isFinite(velocidade) &&
            velocidade > VELOCIDADE_MAX_BLOQUEIO_KMH
        ) {
            return {
                error: `Veículo em movimento (${velocidade} km/h). Por segurança, o bloqueio só é enviado com o veículo parado.`,
            };
        }
    }

    const comando = {
        id: `cmd-${Date.now()}-${crypto.randomInt(0, 100000)}`,
        comando: item.id,
        titulo: item.titulo,
        texto,
        parametros: montado.value.parametros,
        origem: opcoes.origem || "admin",
        solicitante: opcoes.solicitante || null,
        status: "PENDENTE",
        criadoEm: new Date().toISOString(),
        enviadoEm: null,
        respondidoEm: null,
        resposta: null,
        flag: null,
    };

    lista.push(comando);

    trackerStore.saveNow();

    terminal(`📤 Comando na fila (${imei}): ${texto}`);

    notificar(imei, comando);

    if (item.id.startsWith("RELAY_")) {
        alertEngine.emit(imei, {
            type: "COMMAND",
            title: item.titulo,
            message: `Comando ${texto} enviado por ${comando.solicitante || "administrador"}.`,
            data: { commandId: comando.id, command: item.id },
        });
    }

    processarFila(imei);

    return { value: publico(comando) };
}

function cancelar(imei, id) {
    const lista = trackerStore.getCommandList(imei);
    const comando = lista?.find((item) => item.id === id);

    if (!comando) {
        return { error: "Comando não encontrado", notFound: true };
    }

    if (comando.status !== "PENDENTE") {
        return { error: "Só é possível cancelar um comando que ainda não foi enviado." };
    }

    comando.status = "CANCELADO";
    comando.respondidoEm = new Date().toISOString();

    trackerStore.saveNow();

    notificar(imei, comando);

    return { value: publico(comando) };
}

function listar(imei) {
    const lista = trackerStore.getCommandList(imei);

    return lista ? [...lista].reverse().map(publico) : null;
}

/**
 * Envia o próximo comando da fila, se o rastreador estiver conectado e
 * nenhum outro estiver esperando resposta.
 */
function processarFila(imei) {
    const tracker = trackerStore.getTracker(imei);
    const lista = trackerStore.getCommandList(imei);

    if (!tracker || !lista) {
        return;
    }

    expirarPendentes(imei, lista);

    const socket = tracker.socket;

    if (!tracker.online || !socket || socket.destroyed) {
        return;
    }

    if (lista.some((item) => item.status === "ENVIADO")) {
        return;
    }

    const comando = lista.find((item) => item.status === "PENDENTE");

    if (!comando) {
        return;
    }

    comando.flag = novaFlag();

    const serial = Buffer.alloc(2);
    serial.writeUInt16BE(comando.flag & 0xFFFF, 0);

    const pacote = buildCommand(comando.texto, comando.flag, serial, { comIdioma: COM_IDIOMA });

    try {
        socket.write(pacote);
    } catch (error) {
        terminal(`Erro ao enviar comando (${imei}): ${error.message}`);
        return;
    }

    rawLog.registrar({
        imei,
        ip: socket.remoteAddress,
        direcao: "TX",
        buffer: pacote,
        nota: `COMANDO ${comando.texto}`,
    });

    comando.status = "ENVIADO";
    comando.enviadoEm = new Date().toISOString();

    trackerStore.saveSoon();

    terminal(`📨 Comando enviado (${imei}): ${comando.texto}`);

    notificar(imei, comando);

    clearTimeout(prazos.get(imei));

    prazos.set(
        imei,
        setTimeout(() => {
            prazos.delete(imei);

            if (comando.status === "ENVIADO") {
                comando.status = "SEM_RESPOSTA";
                comando.respondidoEm = new Date().toISOString();

                trackerStore.saveSoon();

                terminal(`⌛ Comando sem resposta (${imei}): ${comando.texto}`);

                notificar(imei, comando);

                processarFila(imei);
            }
        }, RESPOSTA_TIMEOUT_MS)
    );
}

function expirarPendentes(imei, lista) {
    const agora = Date.now();

    for (const comando of lista) {
        if (
            comando.status === "PENDENTE" &&
            agora - Date.parse(comando.criadoEm) > PENDENTE_EXPIRA_MS
        ) {
            comando.status = "EXPIRADO";
            comando.respondidoEm = new Date().toISOString();

            notificar(imei, comando);
        }
    }
}

// =====================================================================
// RESPOSTAS
// =====================================================================

/**
 * Resposta (0x15 / 0x21) do rastreador. Casa pela flag; sem flag
 * conhecida, fica com o comando que estava esperando resposta. Mensagem
 * sem comando nenhum esperando = espontânea (ainda assim interpretada).
 */
function receberResposta(imei, info) {
    const texto = String(info.resposta || "");
    const lista = trackerStore.getCommandList(imei) || [];

    const comando =
        lista.find((item) => item.status === "ENVIADO" && item.flag === info.flagServidor) ||
        lista.find((item) => item.status === "ENVIADO");

    if (comando) {
        comando.status = "RESPONDIDO";
        comando.respondidoEm = new Date().toISOString();
        comando.resposta = texto;

        clearTimeout(prazos.get(imei));
        prazos.delete(imei);

        terminal(`📩 Resposta (${imei}) a ${comando.texto}: ${texto}`);

        notificar(imei, comando);
    } else {
        terminal(`📩 Mensagem do rastreador (${imei}): ${texto}`);
    }

    const { config, status } = interpretarResposta(texto);

    if (Object.keys(config).length) {
        const { previous, current } = trackerStore.updateDeviceConfig(imei, config, { leitura: true });

        alertEngine.handleDeviceConfig(imei, previous, current);
    }

    if (Object.keys(status).length) {
        trackerStore.updateDeviceStatus(imei, status);
    }

    trackerStore.saveSoon();

    processarFila(imei);

    return comando ? publico(comando) : null;
}

// =====================================================================
// CONSULTAS AUTOMÁTICAS
// =====================================================================

function automaticosPausados(lista) {
    const automaticos = lista
        .filter((item) => item.origem === "automatico" && !["PENDENTE", "ENVIADO"].includes(item.status))
        .slice(-MAX_AUTOMATICOS_SEM_RESPOSTA);

    if (automaticos.length < MAX_AUTOMATICOS_SEM_RESPOSTA) {
        return false;
    }

    const todosSemResposta = automaticos.every((item) => item.status === "SEM_RESPOSTA");
    const ultimo = Date.parse(automaticos[automaticos.length - 1].respondidoEm || 0);

    return todosSemResposta && Date.now() - ultimo < PAUSA_AUTOMATICOS_MS;
}

function jaNaFila(lista, comandoId) {
    return lista.some(
        (item) => item.comando === comandoId && ["PENDENTE", "ENVIADO"].includes(item.status)
    );
}

function enfileirarAutomatico(imei, comandoId) {
    const lista = trackerStore.getCommandList(imei);

    if (!lista || jaNaFila(lista, comandoId)) {
        return;
    }

    enfileirar(imei, comandoId, {}, { origem: "automatico", solicitante: "servidor" });
}

/** Chamado a cada LOGIN. */
function aoConectar(imei) {
    processarFila(imei);

    if (!AUTOMATICOS) {
        return;
    }

    const lista = trackerStore.getCommandList(imei);

    if (!lista || automaticosPausados(lista)) {
        return;
    }

    const config = trackerStore.getDeviceConfig(imei) || {};
    const lidoEm = Date.parse(config.lidoDoAparelhoEm || 0);

    if (!(Date.now() - lidoEm < CONFIG_IDADE_MAX_MS)) {
        CONSULTAS_DE_CONFIG.forEach((id) => enfileirarAutomatico(imei, id));
    }
}

function verificar() {
    for (const tracker of trackerStore.getAllTrackers()) {
        const lista = trackerStore.getCommandList(tracker.imei);

        if (!lista) {
            continue;
        }

        expirarPendentes(tracker.imei, lista);

        if (!tracker.online) {
            continue;
        }

        processarFila(tracker.imei);

        if (!AUTOMATICOS || !STATUS_INTERVALO_MS || automaticosPausados(lista)) {
            continue;
        }

        const ultimo = ultimoStatus.get(tracker.imei);

        if (ultimo === undefined) {
            // Primeira volta depois de conectar/reiniciar: conta a
            // partir de agora, pra não disparar tudo junto no LOGIN.
            ultimoStatus.set(tracker.imei, Date.now());
            continue;
        }

        if (Date.now() - ultimo >= STATUS_INTERVALO_MS) {
            ultimoStatus.set(tracker.imei, Date.now());
            enfileirarAutomatico(tracker.imei, "STATUS");
        }
    }
}

function iniciar() {
    if (verificacaoTimer) {
        return;
    }

    verificacaoTimer = setInterval(verificar, VERIFICACAO_MS);
    verificacaoTimer.unref?.();
}

module.exports = {
    attachRealtime,
    iniciar,
    enfileirar,
    cancelar,
    listar,
    processarFila,
    receberResposta,
    aoConectar,
};
