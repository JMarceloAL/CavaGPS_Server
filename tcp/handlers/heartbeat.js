// tcp/handlers/heartbeat.js
//
// HEARTBEAT (0x13): status do aparelho (ignição, alimentação, relé,
// tensão, GSM) + ACK. O ACK sai mesmo antes do LOGIN, senão alguns
// modelos derrubam a conexão.

const trackerStore = require("../../data/trackerStore");
const alertEngine = require("../../alerts/alertEngine");

const { buildAck } = require("../../utils/response");

function handleHeartbeat(info, ctx) {
    const { conexao, realtime, log } = ctx;
    const imei = conexao.imei;

    if (imei) {
        const heartbeat =
        {
            status:
                info.status,

            serial:
                info.serial
                    ? info.serial
                        .toString(
                            "hex"
                        )
                        .toUpperCase()
                    : null
        };

        trackerStore.updateHeartbeat(
            imei,
            heartbeat
        );

        // Ignição, alimentação, relé, tensão e GSM (+ alertas).
        alertEngine.handleDeviceStatus(
            imei,
            info.terminal,
            {
                voltageLevel:
                    info.nivelVoltagem,

                gsmLevel:
                    info.nivelGsm,

                voltageText:
                    info.nivelVoltagemDescricao,

                gsmText:
                    info.nivelGsmDescricao
            }
        );

        realtime?.broadcastStatus(
            imei,
            {
                ...heartbeat,

                deviceStatus:
                    trackerStore.getDeviceStatus(
                        imei
                    )
            }
        );
    }

    ctx.enviar(
        buildAck(
            0x13,
            info.serial
        ),
        "ACK HEARTBEAT"
    );

    log.info("ACK HEARTBEAT enviado.");
}

module.exports = handleHeartbeat;
