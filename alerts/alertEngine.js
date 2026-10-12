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
//   DEVICE_CONFIG      configuração do aparelho que atrapalha o servidor
//                      (vibração desligada, envio lento, modo de economia)
//   CLOCK_OFFSET       relógio/fuso do rastreador errado: os pacotes
//                      chegam com horas de diferença e seriam descartados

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
    MOVEMENT: "Alarme de deslocamento",
    SOS: "Botão SOS acionado",
    "GEOFENCE ENTER": "Entrou na cerca (rastreador)",
    "GEOFENCE EXIT": "Saiu da cerca (rastreador)",
    "OVER SPEED": "Excesso de velocidade (rastreador)",
    "LOW BATTERY": "Bateria interna baixa",
    "LOW EXTERNAL BATTERY": "Bateria do veículo baixa",
    "LOW BATTERY PROTECTION": "Proteção de bateria baixa",
    "POWER OFF": "Rastreador desligado",
    "POWER ON": "Rastreador ligado",
    TAMPER: "Violação do rastreador",
    "SIM CHANGE": "Troca de chip",
    DOOR: "Porta aberta",
    "ACC ON": "Ignição ligada",
    "ACC OFF": "Ignição desligada",
};

// Silêncio esperado (heartbeat) × margem = limite do alerta de "sem
// comunicação", quando o intervalo do aparelho é conhecido.
const OFFLINE_EXPECTED_MARGIN = 1.5;

// Relógio errado: N pacotes seguidos com a MESMA diferença (múltiplo
// de 15 min, acima de 50 min), observada por pelo menos X minutos de
// relógio do servidor, com o horário dos pacotes andando junto com o
// relógio. A exigência de tempo separa isso do despejo de buffer (também
// chega com horas de atraso, mas em poucos segundos); a de "andar junto"
// separa de um horário velho repetido.
const CLOCK_MIN_OFFSET_MIN = 50;
const CLOCK_STEP_MIN = 15;
const CLOCK_TOLERANCE_MIN = 3;
const CLOCK_MIN_SAMPLES = 5;
const CLOCK_MIN_SPAN_MS = 5 * 60 * 1000;
const CLOCK_MAX_DRIFT_MS = 2 * 60 * 1000;

// Envio de GPS mais lento que isso (com ignição desligada, que é o
// estado permanente sem o fio do ACC) deixa as rotas com poucos pontos.
const TIMER_ACC_OFF_LENTO_SEG = 60;

// imei -> { offsetMin, amostras, desde }
const clockSamples = new Map();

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
        voltageText: extra.voltageText,
        gsmText: extra.gsmText,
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
        voltageText: info.nivelVoltagemDescricao,
        gsmText: info.nivelGsmDescricao,
    });

    const position = positionOf(info.gpsValido ? info : null);

    const resolvedPosition =
        position.latitude !== null ? position : lastKnownPosition(imei);

    // 0x00 = "sem alarme": é só um pacote de status, não vira evento.
    if (info.codigoAlarme === 0x00) {
        return;
    }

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
            known: info.alarmeConhecido !== false,
            speed: info.velocidade,
        },
    });
}

// =====================================================================
// CONFIGURAÇÃO DO APARELHO
// =====================================================================

/**
 * Compara a configuração lida do aparelho (respostas de PARAM#,
 * SENALM#, TIMER#...) com o que o servidor precisa e avisa UMA vez por
 * problema (de novo só se o problema sumir e voltar).
 */
function handleDeviceConfig(imei, previous, current) {
    const state = trackerStore.getAlertState(imei);

    if (!state) {
        return;
    }

    if (!state.configAvisos) {
        state.configAvisos = {};
    }

    const avisos = [];

    if (current.vibracao && current.vibracao.ligado === false) {
        avisos.push({
            chave: "vibracao",
            title: "Alarme de vibração desligado",
            message:
                "O rastreador está com o alarme de vibração (SENALM) desligado. " +
                "As rotas passam a ser abertas só pela confirmação do GPS, que demora um pouco mais.",
        });
    }

    const accOffSeg = Number(current.timer?.accOffSeg);

    if (Number.isFinite(accOffSeg) && accOffSeg > TIMER_ACC_OFF_LENTO_SEG) {
        avisos.push({
            chave: `timer:${accOffSeg}`,
            title: "Envio de GPS lento",
            message:
                `Com a ignição desligada o rastreador envia o GPS a cada ${accOffSeg} s. ` +
                "Sem o fio do ACC ligado ele fica sempre nesse modo e as rotas ficam com poucos pontos.",
        });
    }

    if (current.sonoDesconecta === true) {
        avisos.push({
            chave: "sono",
            title: "Modo de economia derruba a conexão",
            message:
                "O rastreador desconecta do servidor quando entra em modo de economia " +
                "(SLPDISCONNECT=1). Ele vai aparecer offline com o veículo parado.",
        });
    }

    const ativos = new Set(avisos.map((aviso) => aviso.chave));

    // Problema resolvido: esquece, pra avisar de novo se voltar.
    for (const chave of Object.keys(state.configAvisos)) {
        if (!ativos.has(chave)) {
            delete state.configAvisos[chave];
        }
    }

    for (const aviso of avisos) {
        if (state.configAvisos[aviso.chave]) {
            continue;
        }

        state.configAvisos[aviso.chave] = new Date().toISOString();

        emit(imei, {
            type: "DEVICE_CONFIG",
            title: aviso.title,
            message: aviso.message,
            ...lastKnownPosition(imei),
            data: { config: aviso.chave },
        });
    }

    trackerStore.saveSoon();
}

// =====================================================================
// RELÓGIO DO RASTREADOR
// =====================================================================

/**
 * Chamado para cada pacote com fix VÁLIDO (GPS/alarme), ANTES do filtro
 * de atrasados (sem fix, o horário pode ser o do último fix, velho). Se o rastreador estiver com o fuso errado (ex: alguém mandou
 * GMT,W,3,0# e o modelo aplica o fuso também aos pacotes), todo GPS
 * chega com horas de diferença e é descartado como "atrasado" sem
 * ninguém perceber. Aqui isso vira um aviso.
 */
function checkClock(imei, dataUTC) {
    if (!dataUTC) {
        return;
    }

    const pacoteMs = Date.parse(`${String(dataUTC).replace(" ", "T")}Z`);

    if (!Number.isFinite(pacoteMs)) {
        return;
    }

    const agora = Date.now();
    const diffMin = (agora - pacoteMs) / 60000;
    const arredondado = Math.round(diffMin / CLOCK_STEP_MIN) * CLOCK_STEP_MIN;

    const suspeito =
        Math.abs(diffMin) >= CLOCK_MIN_OFFSET_MIN &&
        Math.abs(diffMin - arredondado) <= CLOCK_TOLERANCE_MIN;

    const state = trackerStore.getAlertState(imei);

    if (!suspeito) {
        clockSamples.delete(imei);

        if (state?.clockOffsetMin && Math.abs(diffMin) < CLOCK_MIN_OFFSET_MIN) {
            state.clockOffsetMin = null;
            trackerStore.saveSoon();
        }

        return;
    }

    const amostra = clockSamples.get(imei);

    // O horário dos pacotes precisa avançar junto com o relógio do
    // servidor (um relógio só deslocado faz isso; um horário velho
    // repetido, não).
    const andouJunto =
        amostra &&
        Math.abs((pacoteMs - amostra.pacoteInicial) - (agora - amostra.desde)) <= CLOCK_MAX_DRIFT_MS;

    if (!amostra || amostra.offsetMin !== arredondado || !andouJunto) {
        clockSamples.set(imei, { offsetMin: arredondado, amostras: 1, desde: agora, pacoteInicial: pacoteMs });
        return;
    }

    amostra.amostras += 1;

    if (
        amostra.amostras < CLOCK_MIN_SAMPLES ||
        agora - amostra.desde < CLOCK_MIN_SPAN_MS ||
        !state ||
        state.clockOffsetMin === arredondado
    ) {
        return;
    }

    state.clockOffsetMin = arredondado;

    const horas = Math.abs(arredondado) / 60;
    const sentido = arredondado > 0 ? "atrasado" : "adiantado";

    emit(imei, {
        type: "CLOCK_OFFSET",
        title: "Relógio do rastreador errado",
        message:
            `Os pacotes estão chegando com o horário ${sentido} cerca de ${horas.toLocaleString("pt-BR")} h. ` +
            "O servidor descarta essas posições como atrasadas. Confira o fuso do aparelho (SMS GMT#).",
        ...lastKnownPosition(imei),
        data: { offsetMinutes: arredondado },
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

        // Com o heartbeat do aparelho conhecido (HBT#), não adianta
        // avisar antes de ele ter tido a chance de mandar o próximo: em
        // "ACC OFF" ele pode ficar até horas sem mandar nada, normalmente.
        const expectedMs = trackerStore.getExpectedSilenceMs(tracker.imei);

        const limitMs = Math.max(
            settings.offline.minutes * 60 * 1000,
            expectedMs ? expectedMs * OFFLINE_EXPECTED_MARGIN : 0
        );

        const limitMinutes = Math.round(limitMs / 60000);

        if (silentMs >= limitMs) {
            if (settings.offline.enabled && !state.offlineNotified) {
                state.offlineNotified = true;

                emit(tracker.imei, {
                    type: "OFFLINE",
                    title: "Rastreador sem comunicação",
                    message: `Sem comunicação há mais de ${limitMinutes} minutos.`,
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
    handleDeviceConfig,
    checkClock,

    // usado pelo canal de comandos (bloqueio/desbloqueio)
    emit,

    // exportados para testes
    isInsideWindow,
    checkOffline,
};
