// tcp/handlers/others.js
//
// Pacotes menores:
//
//   RESPOSTA_COMANDO (0x15 / 0x21)  resposta a um comando 0x80
//   INFORMACAO       (0x94)         tensão externa, ICCID, status texto
//   PEDIDO_HORA      (0x8A)         o rastreador pede a hora: devolvemos
//                                   a hora UTC do servidor
//   EVENTO / DESCONHECIDO           só log + estatística (página de
//                                   administração), para mapear depois

const trackerStore = require("../../data/trackerStore");
const commandService = require("../commandService");

const { buildTimeResponse } = require("../../utils/response");

function handleCommandReply(info, ctx) {
    const imei = ctx.conexao.imei;

    if (!imei) {
        ctx.log.aviso("Resposta de comando recebida antes do LOGIN.");
        return;
    }

    commandService.receberResposta(imei, info);
}

function handleInformation(info, ctx) {
    const imei = ctx.conexao.imei;

    if (!imei) {
        return;
    }

    switch (info.informacao) {
        case "TENSAO_EXTERNA":
            trackerStore.updateDeviceStatus(imei, {
                externalVoltage: info.tensaoExterna,
            });

            ctx.log.info(`🔋 Tensão externa: ${info.tensaoExterna} V`);
            break;

        case "CHIP":
            trackerStore.updateDeviceConfig(imei, {
                chip: { imsi: info.imsi, iccid: info.iccid },
            });

            ctx.log.info(`📶 Chip: ICCID ${info.iccid}`);
            break;

        case "STATUS_TEXTO":
            trackerStore.updateDeviceConfig(imei, {
                statusTexto: { texto: info.texto, valores: info.valores },
            });
            break;

        case "PORTA":
            trackerStore.updateDeviceStatus(imei, { doorOpen: info.portaAberta });
            break;

        default:
            ctx.log.info(`Informação 0x94 não mapeada (${info.subtipo}): ${info.dadosHex}`);
            break;
    }
}

function handleTimeRequest(info, ctx) {
    ctx.enviar(buildTimeResponse(info.serial), "HORA");

    ctx.log.info("🕒 Pedido de hora respondido (UTC).");
}

function handleUnmapped(info, ctx) {
    ctx.log.info(`Pacote ${info.tipo} (${info.protocolo}) recebido — ainda não mapeado.`);
}

module.exports = {
    handleCommandReply,
    handleInformation,
    handleTimeRequest,
    handleUnmapped,
};
