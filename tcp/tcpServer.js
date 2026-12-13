// tcp/tcpServer.js
//
// Conexão TCP com os rastreadores (porta TCP_PORT).
//
// Para cada conexão:
//   1. tcp/frameDecoder.js separa o fluxo em pacotes inteiros (vários
//      pacotes grudados num "data" ou um pacote partido em dois) e
//      confere o CRC;
//   2. cada pacote vai para o log bruto (data/raw) e para o parser.js;
//   3. o pacote decodificado vai para o handler do seu tipo, em
//      tcp/handlers/.
//
// Pacotes com CRC inválido são descartados (GT06_IGNORAR_CRC=1 desliga a
// conferência). Pacotes de tipo desconhecido não são mais jogados fora
// em silêncio: aparecem no log, no terminal e na estatística da página
// de administração.

const net = require("net");

const parsePacket = require("../parser");
const FrameDecoder = require("./frameDecoder");

const trackerStore = require("../data/trackerStore");
const rawLog = require("../data/rawLog");
const positionStore = require("../data/positionStore");
const dayHistory = require("../data/dayHistory");
const alertEngine = require("../alerts/alertEngine");
const commandService = require("./commandService");

const { criarLog, formatarInfoParaTerminal } = require("./log");

const handleLogin = require("./handlers/login");
const handleGps = require("./handlers/gps");
const handleHeartbeat = require("./handlers/heartbeat");
const handleAlarm = require("./handlers/alarm");
const {
    handleCommandReply,
    handleInformation,
    handleTimeRequest,
    handleUnmapped,
} = require("./handlers/others");

const IGNORAR_CRC = process.env.GT06_IGNORAR_CRC === "1";

// Keepalive do TCP: detecta conexão morta (rastreador perdeu sinal sem
// fechar a conexão) sem depender do heartbeat do aparelho, que em "ACC
// OFF" pode demorar horas.
const KEEPALIVE_MS = 60 * 1000;

// Timeout por inatividade só quando o intervalo de heartbeat do aparelho
// é conhecido (HBT#): 2,5× esse intervalo, no mínimo 15 minutos.
const TIMEOUT_MARGEM = 2.5;
const TIMEOUT_MINIMO_MS = 15 * 60 * 1000;

const HANDLERS = {
    LOGIN: handleLogin,
    GPS: handleGps,
    HEARTBEAT: handleHeartbeat,
    ALARME: handleAlarm,
    RESPOSTA_COMANDO: handleCommandReply,
    INFORMACAO: handleInformation,
    PEDIDO_HORA: handleTimeRequest,
    EVENTO: handleUnmapped,
    DESCONHECIDO: handleUnmapped,
};

function createTcpServer(
    port,
    realtime
) {
    const log = criarLog(realtime);

    // Motor de alertas (velocidade, ignição, cercas, sem
    // comunicação, corte de alimentação) usa o WebSocket pra avisar
    // o app na hora.
    alertEngine.attachRealtime(realtime);
    alertEngine.startOfflineMonitor();

    commandService.attachRealtime(realtime);
    commandService.iniciar();

    rawLog.iniciarLimpeza();
    positionStore.iniciarLimpeza();
    dayHistory.iniciarLimpeza();

    const server = net.createServer((socket) => {
        const conexao = {
            socket,
            ip: socket.remoteAddress,
            imei: null,
            decoder: new FrameDecoder(),
        };

        socket.setKeepAlive(true, KEEPALIVE_MS);
        socket.setNoDelay(true);

        log.info("Cliente conectado:", String(conexao.ip));

        const ctx = {
            conexao,
            realtime,
            log,

            /** Envia ao rastreador e registra no log bruto. */
            enviar(buffer, nota) {
                if (socket.destroyed) {
                    return;
                }

                socket.write(buffer);

                rawLog.registrar({
                    imei: conexao.imei,
                    ip: conexao.ip,
                    direcao: "TX",
                    buffer,
                    nota,
                });
            },

            atualizarTimeout() {
                const esperado = conexao.imei
                    ? trackerStore.getExpectedSilenceMs(conexao.imei)
                    : null;

                socket.setTimeout(
                    esperado
                        ? Math.max(TIMEOUT_MINIMO_MS, esperado * TIMEOUT_MARGEM)
                        : 0
                );
            },
        };

        socket.on("data", (chunk) => {
            const { pacotes, descartados } = conexao.decoder.push(chunk);

            for (const lixo of descartados) {
                rawLog.registrar({
                    imei: conexao.imei,
                    ip: conexao.ip,
                    direcao: "RX",
                    buffer: lixo,
                    nota: "DESCARTADO (não forma pacote)",
                });

                log.aviso(`Bytes descartados (não formam pacote GT06): ${lixo.length}`);
            }

            if (pacotes.length > 1) {
                log.info(`📦 ${pacotes.length} pacotes chegaram juntos.`);
            }

            for (const { frame, crcValido } of pacotes) {
                processarPacote(frame, crcValido, ctx);
            }
        });

        // =========================================================
        // DESCONEXÃO
        // =========================================================

        socket.on("close", () => {
            log.info("Cliente desconectado:", String(conexao.ip));

            if (!conexao.imei) {
                return;
            }

            // Só marca offline se esta ainda for a conexão atual do
            // rastreador (ele pode ter reconectado antes de esta fechar).
            if (trackerStore.disconnect(conexao.imei, socket)) {
                realtime?.broadcastOffline(conexao.imei);
            }
        });

        socket.on("timeout", () => {
            log.aviso(`Conexão sem dados há muito tempo, encerrando: ${conexao.imei || conexao.ip}`);
            socket.destroy();
        });

        // =========================================================
        // ERRO
        // =========================================================

        socket.on("error", (err) => {
            log.erro("Erro no socket:", err.message);
        });
    });

    // =============================================================
    // SERVIDOR TCP
    // =============================================================

    server.listen(port, () => {
        log.info(`Servidor TCP ouvindo na porta ${port}`);
    });

    return server;
}

// =============================================================
// UM PACOTE
// =============================================================

function processarPacote(frame, crcValido, ctx) {
    const { conexao, log } = ctx;

    let info;

    try {
        info = parsePacket(frame);
    } catch (err) {
        rawLog.registrar({
            imei: conexao.imei,
            ip: conexao.ip,
            direcao: "RX",
            buffer: frame,
            nota: `ERRO ${err.message}`,
        });

        log.erro("Erro ao interpretar pacote:", err.message);

        return;
    }

    rawLog.registrar({
        imei: conexao.imei || info.imei,
        ip: conexao.ip,
        direcao: "RX",
        buffer: frame,
        nota: `${info.tipo} ${info.protocolo}${crcValido ? "" : " CRC_INVALIDO"}`,
    });

    trackerStore.registrarPacote(conexao.imei || info.imei, info, { crcValido });

    // =====================================================
    // TERMINAL
    // =====================================================

    log.info("");
    log.info("========== PACOTE ==========");
    log.info(`Tipo: ${info.tipo}`);
    log.info(`Protocolo: ${info.protocolo}`);
    log.info(`Tamanho: ${frame.length}`);
    log.info("============================");
    log.info(`HEX: ${frame.toString("hex").toUpperCase()}`);
    log.info(formatarInfoParaTerminal(info));

    if (!crcValido && !IGNORAR_CRC) {
        log.aviso(`⚠️ CRC inválido — pacote ${info.tipo} descartado.`);
        return;
    }

    // Qualquer pacote válido prova que o rastreador está vivo.
    if (conexao.imei) {
        trackerStore.touch(conexao.imei);
    }

    const handler = HANDLERS[info.tipo] || handleUnmapped;

    try {
        handler(info, ctx);
    } catch (err) {
        log.erro(`Erro ao tratar pacote ${info.tipo}:`, err.message);
        console.error(err);
    }
}

module.exports =
    createTcpServer;
