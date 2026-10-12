// tcp/handlers/login.js
//
// LOGIN (0x01): identifica o rastreador pela conexão, responde o ACK e
// libera a fila de comandos. Modelos mais novos mandam também o tipo do
// aparelho e o fuso horário, guardados em deviceConfig.

const trackerStore = require("../../data/trackerStore");
const commandService = require("../commandService");

const { buildAck } = require("../../utils/response");

function handleLogin(info, ctx) {
    const { conexao, log } = ctx;

    if (!info.imei) {
        log.aviso("LOGIN sem IMEI ignorado.");
        return;
    }

    conexao.imei = info.imei;

    trackerStore.setSocket(info.imei, conexao.socket);

    ctx.enviar(buildAck(0x01, info.serial), "ACK LOGIN");

    log.info("LOGIN aceito. IMEI:", info.imei);

    const config = {};

    if (info.tipoDispositivo) {
        config.tipoDispositivo = info.tipoDispositivo;
    }

    if (info.fusoHorario) {
        config.fusoLogin = info.fusoHorario;
    }

    if (Object.keys(config).length) {
        trackerStore.updateDeviceConfig(info.imei, config);
    }

    ctx.atualizarTimeout();

    commandService.aoConectar(info.imei);
}

module.exports = handleLogin;
