// alerts/alertEngine.js
//
// Motor de alertas: recebe os dados que chegam do rastreador (GPS,
// heartbeat, alarmes), compara com as configurações de cada rastreador
// e gera EVENTOS — guardados no histórico (trackerStore.addEvent) e
// enviados na hora pelo WebSocket (tipo "EVENT").
//
// Alertas:
//   SPEEDING           velocidade acima do limite configurado
//   IGNITION_FORBIDDEN ignição ligada dentro da janela proibida
//   OFFLINE / ONLINE   sem comunicação há X minutos / voltou
//   POWER_CUT          alimentação externa desconectada
//   GEOFENCE_ENTER     entrou numa cerca virtual
//   GEOFENCE_EXIT      saiu de uma cerca virtual
//   ALARM              qualquer alarme enviado pelo próprio rastreador
//                      (vibração, SOS...) — sempre registrado

const trackerStore = require("../data/trackerStore");

// Horário de Brasília (UTC-3, sem horário de verão desde 2019).
const BRASILIA_OFFSET_MIN = -180;

const OFFLINE_CHECK_INTERVAL_MS = 60 * 1000;

// Depois de avisar excesso de velocidade, só avisa de novo depois que
// a velocidade cair X km/h abaixo do limite (evita um alerta por
// pacote quando o veículo fica oscilando em volta do limite).
const SPEED_HYSTERESIS_KMH = 5;

// O corte de alimentação pode chegar duas vezes (alarme do rastreador
// + bit de energia no heartbeat): avisa uma vez só nesse intervalo.
const POWER_CUT_DEDUP_MS = 2 * 60 * 1000;

// Margem pra sair de uma cerca (evita entra/sai repetido com o
// veículo parado bem na borda, por oscilação do GPS).
const GEOFENCE_EXIT_MARGIN_MIN_M = 20;
const GEOFENCE_EXIT_MARGIN_RATIO = 0.1;

const ALARM_TITLES = {
    SHOCK: "Alarme de vibração",
    SOS: "Botão SOS acionado",
    GEOFENCE: "Alarme de cerca (rastreador)",
    "OVER SPEED": "Excesso de velocidade (rastreador)",
    "GPS LOST": "Sinal de GPS perdido",
};

let realtime = null;
let offlineTimer = null;

function attachRealtime(rt) {
    realtime = rt;
}

function emit(imei, event) {
    const saved = trackerStore.addEvent(imei, event);

    console.log(`🔔 EVENTO ${saved.type} (${imei}): ${saved.message}`);

    realtime?.broadcastEvent(imei, saved);
    realtime?.broadcastTerminal(`🔔 ${saved.title}: ${saved.message}`);

    return saved;
}

function positionOf(source) {
    const latitude = Number(source?.latitude);
    const longitude = Number(source?.longitude);

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        return { latitude: null, longitude: null };
    }

    return { latitude, longitude };
}

function lastKnownPosition(imei) {
    return positionOf(trackerStore.getTracker(imei)?.gps);
}

function localMinutesNow() {
    const now = new Date();

    const minutes =
        now.getUTCHours() * 60 +
        now.getUTCMinutes() +
        BRASILIA_OFFSET_MIN;

    return ((minutes % 1440) + 1440) % 1440;
}

function parseHHMM(value) {
    const [hours, minutes] = String(value).split(":").map(Number);

    return hours * 60 + minutes;
}

/** Janela pode atravessar a meia-noite (ex: 22:00 → 06:00). */
function isInsideWindow(nowMinutes, start, end) {
    const startMin = parseHHMM(start);
    const endMin = parseHHMM(end);

    if (startMin === endMin) {
        return false;
    }

    return startMin < endMin
        ? nowMinutes >= startMin && nowMinutes < endMin
        : nowMinutes >= startMin || nowMinutes < endMin;
}

// =====================================================================
// GPS — velocidade e cercas
// =====================================================================

/**
 * Chamado para cada GPS ACEITO (em tempo real, com fix válido).
 */
function handleGps(imei, gps) {
    const settings = trackerStore.getSettings(imei);
    const state = trackerStore.getAlertState(imei);

    if (!settings || !state) {
        return;
    }

    const position = positionOf(gps);

    // ---------------- velocidade ----------------

    const speed = Number(gps.velocidade);

    if (settings.speed.enabled && Number.isFinite(speed)) {
        if (!state.speeding && speed > settings.speed.limitKmh) {
            state.speeding = true;

            emit(imei, {
                type: "SPEEDING",
                title: "Excesso de velocidade",
                message: `${speed} km/h (limite: ${settings.speed.limitKmh} km/h).`,
                ...position,
                data: { speed, limitKmh: settings.speed.limitKmh },
            });
        } else if (
            state.speeding &&
            speed <= settings.speed.limitKmh - SPEED_HYSTERESIS_KMH
        ) {
            state.speeding = false;
        }
    } else {
        state.speeding = false;
    }

    // ---------------- cercas virtuais ----------------

    if (position.latitude !== null) {
        for (const fence of trackerStore.getGeofences(imei) || []) {
            const distanceM =
                trackerStore.distanceKm(
                    position.latitude,
                    position.longitude,
                    fence.latitude,
                    fence.longitude
                ) * 1000;

            const wasInside = state.geofenceInside[fence.id];

            const margin = Math.max(
                GEOFENCE_EXIT_MARGIN_MIN_M,
                fence.radiusMeters * GEOFENCE_EXIT_MARGIN_RATIO
            );

            const isInside =
                wasInside === true
                    ? distanceM <= fence.radiusMeters + margin
                    : distanceM <= fence.radiusMeters;

            state.geofenceInside[fence.id] = isInside;

            // Primeira leitura depois de criar a cerca: só registra
            // onde o veículo está, sem avisar.
            if (wasInside === undefined || wasInside === isInside) {
                continue;
            }

            if (isInside && fence.notifyEnter) {
                emit(imei, {
                    type: "GEOFENCE_ENTER",
                    title: `Entrou em "${fence.name}"`,
                    message: `O veículo entrou na cerca "${fence.name}".`,
                    ...position,
                    data: { geofenceId: fence.id, geofenceName: fence.name },
                });
            }

            if (!isInside && fence.notifyExit) {
                emit(imei, {
                    type: "GEOFENCE_EXIT",
                    title: `Saiu de "${fence.name}"`,
                    message: `O veículo saiu da cerca "${fence.name}".`,
                    ...position,
                    data: { geofenceId: fence.id, geofenceName: fence.name },
                });
            }
        }
    }

    trackerStore.saveSoon();
}

// =====================================================================
// STATUS DO APARELHO — ignição e alimentação
// =====================================================================

function reportPowerCut(imei, message, position) {
    const settings = trackerStore.getSettings(imei);
    const state = trackerStore.getAlertState(imei);

    if (!settings || !state) {
        return;
    }

    const last = state.lastPowerCutAt
        ? new Date(state.lastPowerCutAt).getTime()
        : 0;

    if (Date.now() - last < POWER_CUT_DEDUP_MS) {
        return;
    }

    state.lastPowerCutAt = new Date().toISOString();

    if (!settings.powerCut.enabled) {
        trackerStore.saveSoon();
        return;
    }

    emit(imei, {
        type: "POWER_CUT",
        title: "Corte de alimentação",
        message,
        ...(position || lastKnownPosition(imei)),
    });
}

/**
 * Atualiza o status do aparelho com o byte "Terminal Information"
 * (heartbeat e alarmes) e dispara os alertas de ignição/alimentação.
 */
function handleDeviceStatus(imei, terminal, extra = {}) {
    if (!terminal || terminal.raw === null || terminal.raw === undefined) {
        return;
    }

    const { previous, current } = trackerStore.updateDeviceStatus(imei, {
        acc: terminal.accLigado,
        externalPower: terminal.energiaExterna,
        relayCut: terminal.releCortado,
        gpsTracking: terminal.gpsTrackingLigado,
        defense: terminal.defesaAtivada,
        voltageLevel: extra.voltageLevel,
        gsmLevel: extra.gsmLevel,
    });

    const settings = trackerStore.getSettings(imei);

    if (!settings) {
        return;
    }

    // ---------------- ignição ----------------

    if (
        previous.acc === false &&
        current.acc === true &&
        settings.ignition.enabled &&
        isInsideWindow(
            localMinutesNow(),
            settings.ignition.start,
            settings.ignition.end
        )
    ) {
        emit(imei, {
            type: "IGNITION_FORBIDDEN",
            title: "Ignição ligada fora de horário",
            message: `A ignição foi ligada no horário proibido (${settings.ignition.start} às ${settings.ignition.end}).`,
            ...lastKnownPosition(imei),
        });
    }

    // ---------------- alimentação externa ----------------

    if (previous.externalPower === true && current.externalPower === false) {
        reportPowerCut(
            imei,
            "A alimentação externa do rastreador foi desconectada."
        );
    }
}

// =====================================================================
// ALARMES DO RASTREADOR
// =====================================================================

/**
 * Chamado para cada alarme EM TEMPO REAL (não atrasado).
 */
function handleAlarm(imei, info) {
    handleDeviceStatus(imei, info.terminal, {
        voltageLevel: info.nivelVoltagem,
        gsmLevel: info.nivelGsm,
    });

    const position = positionOf(info.gpsValido ? info : null);

    const resolvedPosition =
        position.latitude !== null ? position : lastKnownPosition(imei);

    // 0x02 = POWER CUT: vira o alerta de corte de alimentação.
    if (info.codigoAlarme === 0x02) {
        reportPowerCut(
            imei,
            "O rastreador informou corte de alimentação.",
            resolvedPosition
        );
        return;
    }

    emit(imei, {
        type: "ALARM",
        title: ALARM_TITLES[info.alarme] || "Alarme do rastreador",
        message: info.alarmeDescricao
            ? `Alarme: ${info.alarmeDescricao}.`
            : "O rastreador enviou um alarme.",
        ...resolvedPosition,
        data: {
            alarmCode: info.codigoAlarme,
            alarm: info.alarme,
            speed: info.velocidade,
        },
    });
}

// =====================================================================
// SEM COMUNICAÇÃO
// =====================================================================

function checkOffline() {
    for (const tracker of trackerStore.getAllTrackers()) {
        const settings = trackerStore.getSettings(tracker.imei);
        const state = tracker.alertState;

        if (!settings || !state || !tracker.lastSeen) {
            continue;
        }

        const silentMs =
            Date.now() - new Date(tracker.lastSeen).getTime();

        const limitMs = settings.offline.minutes * 60 * 1000;

        if (silentMs >= limitMs) {
            if (settings.offline.enabled && !state.offlineNotified) {
                state.offlineNotified = true;

                emit(tracker.imei, {
                    type: "OFFLINE",
                    title: "Rastreador sem comunicação",
                    message: `Sem comunicação há mais de ${settings.offline.minutes} minutos.`,
                    ...positionOf(tracker.gps),
                    data: { lastSeen: tracker.lastSeen },
                });
            }
        } else if (state.offlineNotified) {
            state.offlineNotified = false;

            emit(tracker.imei, {
                type: "ONLINE",
                title: "Rastreador voltou a se comunicar",
                message: "O rastreador voltou a enviar dados.",
                ...positionOf(tracker.gps),
            });
        }
    }
}

function startOfflineMonitor() {
    if (offlineTimer) {
        return;
    }

    offlineTimer = setInterval(checkOffline, OFFLINE_CHECK_INTERVAL_MS);
}

module.exports = {
    attachRealtime,
    startOfflineMonitor,
    handleGps,
    handleDeviceStatus,
    handleAlarm,

    // exportados para testes
    isInsideWindow,
    checkOffline,
};
