// tcp/handlers/gps.js
//
// Posição (0x12 / 0x22). Ordem dos filtros:
//
//   1. sem fix válido           -> ignorado (só prova que está vivo)
//   2. atrasado / fora de ordem -> NÃO vai para o tempo real nem mexe na
//                                  posição atual, mas é gravado no
//                                  histórico de posições e, se couber,
//                                  entra na rota em andamento
//   3. salto impossível         -> descartado (erro do GPS)
//   4. aceito                   -> posição atual, alertas, app, rota

const trackerStore = require("../../data/trackerStore");
const positionStore = require("../../data/positionStore");
const alertEngine = require("../../alerts/alertEngine");

function montarGps(info) {
    return {
        latitude:
            info.latitude,

        longitude:
            info.longitude,

        velocidade:
            info.velocidade,

        satelites:
            info.satelites,

        curso:
            info.curso,

        gpsValido:
            info.gpsValido,

        data:
            info.data,

        dataUTC:
            info.dataUTC
    };
}

function handleGps(info, ctx) {
    const { conexao, realtime, log } = ctx;
    const imei = conexao.imei;

    if (!imei) {
        log.aviso("Pacote GPS recebido antes do LOGIN.");
        return;
    }

    const gps = montarGps(info);

    if (info.lbs) {
        trackerStore.updateLbs(imei, info.lbs);
    }

    // 0x22 informa a ignição no próprio pacote.
    if (typeof info.accLigado === "boolean") {
        trackerStore.updateDeviceStatus(imei, { acc: info.accLigado });
    }

    // ---------------------------------------------
    // GPS sem fix válido? (sem satélite)
    // ---------------------------------------------
    //
    // Coordenadas sem fix são velhas ou zeradas:
    // não viram a posição atual nem ponto de rota.
    //

    if (!trackerStore.isValidFix(gps)) {
        trackerStore.touch(imei);

        log.info("🛰️ GPS sem fix válido ignorado:", gps.dataUTC);

        return;
    }

    // Relógio/fuso do aparelho errado? (antes do filtro de atrasados,
    // que descartaria tudo sem avisar). Reenvio de buffer não conta.
    if (info.reenvio !== true) {
        alertEngine.checkClock(imei, gps.dataUTC);
    }

    // ---------------------------------------------
    // Pacote atrasado? (reenvio de buffer)
    // ---------------------------------------------
    //
    // Pacotes antigos demais (buffer do rastreador), marcados como
    // reenvio (0x22) ou fora de ordem (mais antigos que a última posição
    // aceita) não atualizam a posição, não vão pro app e não disparam
    // rota/parada — mas não se perdem: vão para o histórico de posições
    // e preenchem a rota em andamento.
    //

    const pacoteAtrasado =
        info.reenvio === true ||
        trackerStore.isEventoAtrasado(
            gps.dataUTC
        ) ||
        trackerStore.isAnteriorAUltimaPosicao(
            imei,
            gps.dataUTC
        );

    if (pacoteAtrasado) {
        trackerStore.touch(imei);

        positionStore.registrar(imei, gps, { atrasado: true });

        const late = trackerStore.addLatePoint(imei, gps);

        log.info(
            late.added
                ? `📼 Pacote GPS atrasado guardado no histórico e na rota: ${gps.dataUTC}`
                : `📼 Pacote GPS atrasado guardado no histórico: ${gps.dataUTC}`
        );

        return;
    }

    // ---------------------------------------------
    // Salto impossível? (erro do GPS)
    // ---------------------------------------------

    if (trackerStore.isSaltoImpossivel(imei, gps)) {
        trackerStore.touch(imei);

        log.info(`🦘 Salto de GPS descartado: ${gps.latitude}, ${gps.longitude} (${gps.dataUTC})`);

        return;
    }

    // ---------------------------------------------
    // Atualiza última posição
    // ---------------------------------------------

    trackerStore.updateGPS(
        imei,
        gps
    );

    positionStore.registrar(imei, gps);

    // Alertas de velocidade e de cercas.
    alertEngine.handleGps(
        imei,
        gps
    );

    // ---------------------------------------------
    // Envia localização em tempo real
    // ---------------------------------------------

    realtime?.broadcastLocation(
        imei,
        gps
    );

    // ---------------------------------------------
    // Verifica velocidade
    // ---------------------------------------------

    const estaMovendo =
        trackerStore.isMovingSpeed(
            Number(gps.velocidade)
        );

    const tracker =
        trackerStore.getTracker(
            imei
        );

    if (estaMovendo) {
        tratarMovimento(imei, gps, tracker, ctx);
    } else {
        tratarParado(imei, gps, tracker, ctx);
    }
}

// =====================================================================
// MOVIMENTO
// =====================================================================

function anunciarRota(imei, resultado, ctx) {
    const { realtime, log } = ctx;

    log.info("🚗 ROTA INICIADA:", resultado.route.id);

    realtime?.broadcastRouteStarted(
        imei,
        resultado.route
    );

    realtime?.broadcastMovement(
        imei,
        true,
        resultado.route.id
    );
}

function tratarMovimento(imei, gps, tracker, ctx) {
    const { realtime, log } = ctx;

    // Movimento real detectado — cancela qualquer confirmação de
    // "ficou parado" em andamento, mesmo que isso ainda não abra uma
    // rota.
    trackerStore.clearIdleTimer(
        imei
    );

    if (!tracker.movement.moving) {
        if (trackerStore.hasValidAlarmPending(imei)) {
            // Caminho principal: alarme de vibração recente + velocidade.
            const resultado =
                trackerStore.startRoute(
                    imei,
                    gps,
                    "ALARM_AND_SPEED"
                );

            trackerStore.clearMovementCandidate(imei);

            if (resultado.started) {
                anunciarRota(imei, resultado, ctx);
            }
        } else {
            // Sem alarme de vibração (ex: SENALM desligado no aparelho):
            // só abre a rota depois de alguns pontos andando E de um
            // deslocamento real — ruído de GPS parado não anda 100 m.
            const candidato =
                trackerStore.registerMovementCandidate(
                    imei,
                    gps
                );

            if (candidato.confirmado) {
                const [primeiro, ...meio] =
                    candidato.pontos.slice(0, -1);

                const resultado =
                    trackerStore.startRoute(
                        imei,
                        primeiro,
                        "GPS"
                    );

                if (resultado.started) {
                    // Pontos intermediários do candidato entram na rota;
                    // o ponto atual entra logo abaixo.
                    meio.forEach((ponto) =>
                        trackerStore.addRoutePoint(imei, ponto)
                    );

                    log.info("🚗 Movimento confirmado pelo GPS (sem alarme de vibração).");

                    anunciarRota(imei, resultado, ctx);
                }
            } else {
                log.info(
                    `Velocidade sem alarme de vibração — aguardando confirmação pelo GPS (${candidato.pontos.length} ponto(s)).`
                );
            }
        }
    }

    // Adiciona ponto à rota (só tem efeito se já estiver em uma rota
    // ativa — se a rota não foi aberta acima, isso é um no-op).
    const pontoResultado =
        trackerStore.addRoutePoint(
            imei,
            gps
        );

    if (pontoResultado.added) {
        realtime?.broadcastRoutePoint(
            imei,
            pontoResultado.route.id,
            pontoResultado.point
        );
    }
}

// =====================================================================
// VELOCIDADE ZERO
// =====================================================================

function tratarParado(imei, gps, tracker, ctx) {
    const { realtime, log } = ctx;

    trackerStore.clearMovementCandidate(imei);

    if (tracker?.movement.moving) {
        // Estava em rota e parou: finaliza a rota (depois da
        // confirmação) e salva a localização parada.
        trackerStore.registerPossibleStop(
            imei,
            gps,

            (stoppedLocation, route) => {
                log.info("🛑 ROTA FINALIZADA:", route.id);

                realtime?.broadcastRouteFinished(
                    imei,
                    route
                );

                realtime?.broadcastStoppedLocation(
                    imei,
                    stoppedLocation
                );

                realtime?.broadcastMovement(
                    imei,
                    false,
                    null
                );
            }
        );

        return;
    }

    // Simplesmente ficou parado (não estava em rota): confirma após 5
    // minutos parado e salva a localização (deduplicada, se for o mesmo
    // lugar de antes).
    trackerStore.registerIdleStop(
        imei,
        gps,

        (stoppedLocation) => {
            log.info(
                `📍 Localização parada registrada: ${stoppedLocation.latitude}, ${stoppedLocation.longitude}`
            );

            realtime?.broadcastStoppedLocation(
                imei,
                stoppedLocation
            );
        }
    );
}

module.exports = handleGps;
module.exports.montarGps = montarGps;
