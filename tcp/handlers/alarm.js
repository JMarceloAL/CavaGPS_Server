// tcp/handlers/alarm.js
//
// ALARME (0x16 / 0x26): registra o código (estatística), gera o evento,
// marca "alarme pendente" quando o alarme indica movimento (vibração,
// deslocamento) e pode abrir a rota se o próprio alarme já vier com
// velocidade. Sempre responde o ACK.

const trackerStore = require("../../data/trackerStore");
const positionStore = require("../../data/positionStore");
const alertEngine = require("../../alerts/alertEngine");

const { buildAck } = require("../../utils/response");
const { montarGps } = require("./gps");

function handleAlarm(info, ctx) {
    const { conexao, realtime, log } = ctx;
    const imei = conexao.imei;

    log.info("🚨 PACOTE ALARME RECEBIDO.");
    log.info("IMEI:", String(imei));
    log.info(`Alarme: ${info.alarmeDescricao} (${info.alarme}, código ${info.codigoAlarme})`);
    log.info("Data:", String(info.data));

    if (imei) {
        trackerStore.registrarCodigoAlarme(imei, info);

        if (info.lbs) {
            trackerStore.updateLbs(imei, info.lbs);
        }

        if (trackerStore.isValidFix(info)) {
            alertEngine.checkClock(imei, info.dataUTC);
        }
    }

    // ---------------------------------------------
    // Alarme atrasado (buffer)?
    // ---------------------------------------------
    //
    // Não vira "pendente" (não deve confirmar movimento agora), não vai
    // pro app e não abre rota. A posição dele, se válida, vai para o
    // histórico de posições.
    //

    const alarmeAtrasado =
        trackerStore.isEventoAtrasado(
            info.dataUTC
        );

    if (alarmeAtrasado) {
        log.info("📼 Pacote ALARME atrasado descartado:", String(info.dataUTC));

        if (imei && trackerStore.isValidFix(info)) {
            positionStore.registrar(imei, montarGps(info), { atrasado: true });
        }
    }

    if (imei && !alarmeAtrasado) {
        // Só alarmes de movimento (vibração, deslocamento, velocidade)
        // confirmam o início de uma rota. Corte de energia, SOS etc.
        // não significam que o veículo está andando.
        if (info.alarmeMovimento) {
            trackerStore.registerAlarm(
                imei,
                info
            );
        }

        // Histórico de alarmes + alerta de corte de alimentação.
        alertEngine.handleAlarm(
            imei,
            info
        );

        realtime?.broadcastAlarm(
            imei,
            info
        );

        iniciarRotaPeloAlarme(imei, info, ctx);
    }

    ctx.enviar(
        buildAck(
            Number.parseInt(info.protocolo, 16),
            info.serial
        ),
        "ACK ALARME"
    );

    log.info("ACK ALARME enviado.");
}

/**
 * Se o próprio alarme já vem com velocidade suficiente (e fix válido),
 * a rota pode começar por ele.
 */
function iniciarRotaPeloAlarme(imei, info, ctx) {
    const { realtime, log } = ctx;

    if (
        !info.alarmeMovimento ||
        !trackerStore.isValidFix(info) ||
        !trackerStore.isMovingSpeed(Number(info.velocidade))
    ) {
        return;
    }

    const resultado =
        trackerStore.startRoute(
            imei,
            montarGps(info),
            "ALARM"
        );

    if (!resultado.started) {
        return;
    }

    realtime?.broadcastRouteStarted(
        imei,
        resultado.route
    );

    realtime?.broadcastMovement(
        imei,
        true,
        resultado.route.id
    );

    log.info(`🚗 Movimento detectado pelo alarme: rota ${resultado.route.id}`);
}

module.exports = handleAlarm;
