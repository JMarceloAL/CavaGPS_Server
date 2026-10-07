// data/trackerStore.js

const persistence = require("./persistence");
const historyStore = require("./historyStore");

const trackers = new Map();

const MAX_STOPPED_LOCATIONS = 10;
const MAX_ROUTES = 10;

// Velocidade acima disso é considerada movimento.
// 0.5 km/h evita iniciar/continuar uma rota por pequenas oscilações
// de arredondamento do GPS.
const MOVEMENT_SPEED_THRESHOLD = 0.5;

// Depois de receber velocidade zero, aguardamos esse tempo antes
// de confirmar que o rastreador realmente parou (sem receber um
// novo sinal de movimento nesse intervalo).
const STOP_CONFIRMATION_MS = 5 * 60 * 1000; // 5 minutos

// Depois de um alarme de vibração, esperamos esse tempo por um
// sinal de GPS que confirme movimento de fato. Se passar desse
// prazo sem confirmação, consideramos o alarme "expirado" (falso
// alarme / apenas um toque no veículo parado) e não usamos mais
// ele pra iniciar uma rota sozinho.
const ALARM_PENDING_EXPIRATION_MS = 3 * 60 * 1000; // 3 minutos

// Duas posições dentro desse raio são consideradas "o mesmo lugar"
// (ruído normal de GPS parado, sem deslocamento real). Evita que
// pequenas oscilações de coordenada gerem várias entradas na lista
// de localizações paradas para o que é, na prática, o mesmo ponto.
const SAME_LOCATION_RADIUS_KM = 0.03; // 30 metros

// Limite de pontos guardados por rota. Acima disso a rota é
// "afinada" (descarta um ponto a cada dois), pra uma viagem longa
// não inchar o store.json e as respostas da API.
const MAX_ROUTE_POINTS = 1000;

// =====================================================================
// PACOTES ATRASADOS (BUFFER DO RASTREADOR)
// =====================================================================
//
// Quando o rastreador fica sem sinal, ele guarda os pontos localmente
// e manda tudo de uma vez ao reconectar. Cada pacote já traz o
// horário REAL do evento (decodificado pelo parser em `dataUTC`), que
// pode ser bem diferente do horário em que o pacote chegou no
// servidor. Se a diferença passar desse limite, tratamos como um
// pacote "atrasado" (reenvio de buffer) e ele é DESCARTADO: não
// atualiza a última posição, não é enviado ao app e não dispara
// lógica de rota ou parada.
const REALTIME_TOLERANCE_MS = 90 * 1000; // 90 segundos

/**
 * Estrutura:
 *
 * {
 *   imei,
 *   socket,
 *   online,
 *   lastSeen,
 *
 *   gps,
 *   heartbeat,
 *
 *   movement: {
 *      moving,
 *      alarmPending,
 *      routeId,
 *      stopTimer,
 *      lastMovementAt,
 *      lastAlarmAt
 *   },
 *
 *   stoppedLocations: [],
 *   routes: []
 * }
 */

function createIfNotExists(imei) {
    if (!trackers.has(imei)) {
        trackers.set(imei, {
            imei,
            socket: null,
            online: false,
            lastSeen: null,

            gps: null,
            heartbeat: null,

            movement: {
                moving: false,
                alarmPending: false,
                routeId: null,
                stopTimer: null,
                idleTimer: null,
                lastMovementAt: null,
                lastAlarmAt: null
            },

            stoppedLocations: [],
            routes: [],

            settings: defaultSettings(),
            geofences: [],
            events: [],
            deviceStatus: {},
            alertState: defaultAlertState()
        });
    }

    return trackers.get(imei);
}

/**
 * Monta um snapshot "serializável" do estado atual de todos os
 * rastreadores, pra gravar em disco.
 *
 * NUNCA inclui:
 * - socket (referência de conexão TCP viva, não serializável)
 * - movement.stopTimer (timer do Node, não serializável e não faz
 *   sentido sobreviver a um restart do processo)
 */
function buildSnapshot() {
    const snapshot = {};

    trackers.forEach((tracker, imei) => {
        snapshot[imei] = {
            imei: tracker.imei,
            online: tracker.online,
            lastSeen: tracker.lastSeen,

            gps: tracker.gps,
            heartbeat: tracker.heartbeat,

            movement: {
                moving:
                    tracker.movement.moving,

                alarmPending:
                    tracker.movement.alarmPending,

                routeId:
                    tracker.movement.routeId,

                lastMovementAt:
                    tracker.movement.lastMovementAt,

                lastAlarmAt:
                    tracker.movement.lastAlarmAt
            },

            stoppedLocations:
                tracker.stoppedLocations,

            routes:
                tracker.routes,

            settings:
                tracker.settings,

            geofences:
                tracker.geofences,

            events:
                tracker.events,

            deviceStatus:
                tracker.deviceStatus,

            alertState:
                tracker.alertState
        };
    });

    return snapshot;
}

/**
 * Recarrega o Map de rastreadores a partir de um snapshot lido do
 * disco.
 *
 * `online` sempre volta como `false` e `socket` como `null`,
 * porque conexões TCP não sobrevivem a um restart do processo —
 * o rastreador só volta a ficar "online" de verdade quando
 * reconectar e mandar um novo LOGIN.
 */
function restoreFromSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") {
        return;
    }

    Object.keys(snapshot).forEach((imei) => {
        const saved = snapshot[imei] || {};
        const movementSalvo = saved.movement || {};

        trackers.set(imei, {
            imei,
            socket: null,
            online: false,
            lastSeen: saved.lastSeen || null,

            gps: saved.gps || null,
            heartbeat: saved.heartbeat || null,

            movement: {
                moving:
                    movementSalvo.moving || false,

                alarmPending:
                    movementSalvo.alarmPending || false,

                routeId:
                    movementSalvo.routeId || null,

                // Nunca restaurado — se havia uma confirmação de
                // parada em andamento, ela recomeça do zero quando
                // chegar o próximo sinal parado.
                stopTimer: null,
                idleTimer: null,

                lastMovementAt:
                    movementSalvo.lastMovementAt || null,

                lastAlarmAt:
                    movementSalvo.lastAlarmAt || null
            },

            stoppedLocations:
                Array.isArray(saved.stoppedLocations)
                    ? saved.stoppedLocations
                    : [],

            routes:
                Array.isArray(saved.routes)
                    ? saved.routes
                    : [],

            settings:
                sanitizeSettings(
                    saved.settings,
                    defaultSettings()
                ),

            geofences:
                Array.isArray(saved.geofences)
                    ? saved.geofences
                    : [],

            events:
                Array.isArray(saved.events)
                    ? saved.events
                    : [],

            deviceStatus:
                saved.deviceStatus || {},

            alertState: {
                ...defaultAlertState(),
                ...(saved.alertState || {}),
                geofenceInside: {
                    ...(saved.alertState?.geofenceInside || {})
                }
            }
        });
    });
}

/**
 * Deve ser chamada uma única vez, na inicialização do servidor,
 * ANTES de aceitar conexões TCP ou requisições HTTP.
 *
 * - Carrega os dados persistidos em disco (rotas, localizações
 *   paradas, última posição de cada rastreador), se existirem.
 * - Registra a função de snapshot, pra próxima vez que algo
 *   precisar ser salvo.
 * - Garante que os dados mais recentes sejam gravados ao encerrar
 *   o processo (Ctrl+C, restart do gerenciador de processos etc).
 */
function initialize() {
    const snapshot = persistence.load();

    restoreFromSnapshot(snapshot);

    // Rotas finalizadas que já estavam no store.json entram no
    // histórico permanente (relatórios), se ainda não estiverem lá.
    trackers.forEach((tracker) => {
        historyStore.backfill(tracker.routes);
    });

    persistence.configure(buildSnapshot);
    persistence.attachExitHandlers();

    console.log(
        `[trackerStore] ${trackers.size} rastreador(es) restaurado(s) do disco.`
    );
}

function setSocket(imei, socket) {
    const tracker = createIfNotExists(imei);

    tracker.socket = socket;
    tracker.online = true;
    tracker.lastSeen = new Date();
}

function disconnect(imei) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return;
    }

    tracker.online = false;
    tracker.socket = null;
    tracker.lastSeen = new Date();

    // Não encerramos uma rota automaticamente apenas porque
    // o TCP caiu. Isso evita criar uma rota falsa.
}

function updateGPS(imei, gps) {
    const tracker = createIfNotExists(imei);

    tracker.gps = gps;
    tracker.lastSeen = new Date();

    // Frequente (chega a cada poucos segundos) — usa o debounce
    // pra não gravar no disco várias vezes por segundo.
    persistence.schedule();
}

function updateHeartbeat(imei, heartbeat) {
    const tracker = createIfNotExists(imei);

    tracker.heartbeat = heartbeat;
    tracker.lastSeen = new Date();

    persistence.schedule();
}

/**
 * Marca que recebemos um alarme de vibração.
 *
 * O alarme não inicia sozinho uma rota.
 * Ele coloca o rastreador em estado "movimento pendente".
 *
 * O próximo GPS com velocidade > 0.5 km/h confirma
 * que realmente começou um deslocamento.
 */
function registerAlarm(imei, alarm) {
    const tracker = createIfNotExists(imei);

    const agora = new Date();

    tracker.movement.alarmPending = true;
    tracker.movement.lastAlarmAt = agora;

    // Importante e pouco frequente — grava imediatamente.
    persistence.flush();

    return {
        ...alarm,
        timestamp: agora.toISOString()
    };
}

/**
 * Retorna se o rastreador tem um alarme de vibração pendente e
 * ainda dentro do prazo de confirmação por movimento. Depois de
 * ALARM_PENDING_EXPIRATION_MS sem um sinal de GPS que confirme
 * movimento, o alarme deixa de valer sozinho pra iniciar uma rota
 * (evita abrir rota por um alarme antigo, de um toque isolado no
 * veículo parado).
 */
function hasValidAlarmPending(imei) {
    const tracker = trackers.get(imei);

    if (!tracker || !tracker.movement.alarmPending) {
        return false;
    }

    if (!tracker.movement.lastAlarmAt) {
        return true;
    }

    const decorrido =
        Date.now() -
        new Date(tracker.movement.lastAlarmAt).getTime();

    if (decorrido > ALARM_PENDING_EXPIRATION_MS) {
        // Expira o alarme pendente pra não ficar reavaliando isso
        // de novo a cada pacote.
        tracker.movement.alarmPending = false;
        persistence.schedule();
        return false;
    }

    return true;
}

/**
 * Retorna se a velocidade representa movimento.
 */
function isMovingSpeed(velocidade) {
    const speed = Number(velocidade);

    if (!Number.isFinite(speed)) {
        return false;
    }

    return speed > MOVEMENT_SPEED_THRESHOLD;
}

/**
 * Retorna se o GPS tem um fix válido (satélites travados e
 * coordenadas reais). Sem fix, o rastreador manda coordenadas velhas
 * ou zeradas, que não podem virar a posição atual nem ponto de rota.
 */
function isValidFix(gps) {
    if (!gps || gps.gpsValido !== true) {
        return false;
    }

    const lat = Number(gps.latitude);
    const lon = Number(gps.longitude);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return false;
    }

    return !(lat === 0 && lon === 0);
}

/**
 * Horário REAL do evento GPS (dataUTC do pacote) em ISO 8601. Sem
 * dataUTC válido, usa o horário atual do servidor.
 */
function gpsTimeISO(gps) {
    if (gps?.dataUTC) {
        const timestamp = new Date(
            `${gps.dataUTC.replace(" ", "T")}Z`
        );

        if (Number.isFinite(timestamp.getTime())) {
            return timestamp.toISOString();
        }
    }

    return new Date().toISOString();
}

/**
 * Retorna true se um evento (GPS ou alarme) com esse horário
 * (dataUTC, no formato "AAAA-MM-DD HH:mm:ss" já em UTC, como o
 * parser.js entrega) é antigo demais pra ser tratado como
 * acontecendo agora — ou seja, é um reenvio de buffer do
 * rastreador, não um evento em tempo real.
 *
 * Sem dataUTC (ou formato inválido) não dá pra saber, então por
 * segurança tratamos como "em tempo real" nesse caso.
 */
function isEventoAtrasado(dataUTC) {
    if (!dataUTC) {
        return false;
    }

    const timestampEvento = new Date(
        `${dataUTC.replace(" ", "T")}Z`
    ).getTime();

    if (!Number.isFinite(timestampEvento)) {
        return false;
    }

    const idadeMs = Date.now() - timestampEvento;

    return idadeMs > REALTIME_TOLERANCE_MS;
}

/**
 * Retorna true se o GPS com esse dataUTC é mais antigo (ou igual)
 * à última posição já aceita pro rastreador — ou seja, chegou fora
 * de ordem e não deve sobrescrever a posição atual.
 *
 * Comparação direta de string funciona porque o formato
 * "AAAA-MM-DD HH:mm:ss" é ordenável lexicograficamente.
 */
function isAnteriorAUltimaPosicao(imei, dataUTC) {
    const ultimaData = trackers.get(imei)?.gps?.dataUTC;

    if (!dataUTC || !ultimaData) {
        return false;
    }

    return dataUTC <= ultimaData;
}

/**
 * Atualiza só o "visto por último" (um pacote descartado ainda
 * prova que o rastreador está vivo), sem mexer na posição.
 */
function touch(imei) {
    const tracker = createIfNotExists(imei);

    tracker.lastSeen = new Date();
}

/**
 * Cria uma nova rota.
 */
function startRoute(imei, gps, source = "GPS") {
    const tracker = createIfNotExists(imei);

    // Se já existe rota, não cria outra.
    if (tracker.movement.moving && tracker.movement.routeId) {
        return {
            started: false,
            route: getCurrentRoute(tracker)
        };
    }

    const routeId =
        `${imei}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

    const agora = new Date();

    const route = {
        id: routeId,
        imei,
        startedAt: gpsTimeISO(gps),
        finishedAt: null,

        startSource: source,

        startLocation: cloneGPS(gps),
        endLocation: null,

        distanceKm: 0,

        maxSpeed: Number(gps.velocidade) || 0,

        points: [
            {
                ...cloneGPS(gps),
                timestamp:
                    gps.dataUTC ||
                    gps.data ||
                    agora.toISOString()
            }
        ]
    };

    tracker.routes.unshift(route);

    // Mantém somente as 10 últimas rotas.
    while (tracker.routes.length > MAX_ROUTES) {
        tracker.routes.pop();
    }

    tracker.movement.moving = true;
    tracker.movement.routeId = routeId;
    tracker.movement.lastMovementAt = agora;
    tracker.movement.alarmPending = false;

    clearStopTimer(tracker);
    clearIdleTimer(imei);

    // Início de rota é um evento importante — grava imediatamente
    // em vez de esperar o debounce.
    persistence.flush();

    return {
        started: true,
        route
    };
}

/**
 * Adiciona um ponto GPS à rota atual.
 */
function addRoutePoint(imei, gps) {
    const tracker = createIfNotExists(imei);

    if (
        !tracker.movement.moving ||
        !tracker.movement.routeId
    ) {
        return {
            added: false,
            route: null
        };
    }

    const route = tracker.routes.find(
        (item) =>
            item.id === tracker.movement.routeId
    );

    if (!route) {
        tracker.movement.moving = false;
        tracker.movement.routeId = null;

        return {
            added: false,
            route: null
        };
    }

    const ponto = {
        ...cloneGPS(gps),
        timestamp:
            gps.dataUTC ||
            gps.data ||
            new Date().toISOString()
    };

    // Calcula distância do último ponto.
    const ultimoPonto =
        route.points[route.points.length - 1];

    if (ultimoPonto) {
        const distancia =
            distanceKm(
                ultimoPonto.latitude,
                ultimoPonto.longitude,
                ponto.latitude,
                ponto.longitude
            );

        // Ignora saltos absurdos do GPS.
        if (distancia >= 0 && distancia < 5) {
            route.distanceKm += distancia;
        }
    }

    route.points.push(ponto);

    if (route.points.length > MAX_ROUTE_POINTS) {
        const ultimoIndex = route.points.length - 1;

        route.points = route.points.filter(
            (_, index) =>
                index === 0 ||
                index === ultimoIndex ||
                index % 2 === 0
        );
    }

    const velocidade =
        Number(gps.velocidade);

    if (
        Number.isFinite(velocidade) &&
        velocidade > route.maxSpeed
    ) {
        route.maxSpeed = velocidade;
    }

    tracker.movement.lastMovementAt =
        new Date();

    clearStopTimer(tracker);

    // Frequente enquanto a rota está em andamento — debounced.
    persistence.schedule();

    return {
        added: true,
        point: ponto,
        route
    };
}

/**
 * Inicia o processo de confirmação de parada.
 *
 * IMPORTANTE: diferente da versão antiga, essa função NÃO reinicia
 * o cronômetro a cada sinal de velocidade zero que chega. Se
 * reiniciasse, e o rastreador manda pings periódicos mesmo parado
 * (o que ele sempre faz), o cronômetro nunca completaria os 5
 * minutos e a parada nunca seria confirmada.
 *
 * O cronômetro só é iniciado uma vez, no primeiro sinal parado
 * depois de um período em movimento, e só é cancelado quando um
 * sinal de movimento real chega (isso já acontece em startRoute e
 * addRoutePoint, que chamam clearStopTimer).
 */
function registerPossibleStop(imei, gps, onStopped) {
    const tracker = createIfNotExists(imei);

    if (!tracker.movement.moving) {
        return false;
    }

    // Já existe uma confirmação de parada em andamento — não
    // reinicia, apenas deixa o cronômetro correr.
    if (tracker.movement.stopTimer) {
        return true;
    }

    // Horário em que o veículo parou de fato (primeiro sinal
    // parado) — a rota termina aqui, não 5 minutos depois, quando a
    // confirmação dispara.
    const paradoDesde = gpsTimeISO(gps);

    tracker.movement.stopTimer =
        setTimeout(() => {
            const currentTracker =
                trackers.get(imei);

            if (!currentTracker) {
                return;
            }

            currentTracker.movement.stopTimer =
                null;

            // Ainda está em movimento?
            if (
                currentTracker.movement.moving
            ) {
                // Usa a posição mais recente conhecida do
                // rastreador (pode ter chegado GPS mais novo desde
                // o sinal que iniciou essa confirmação de parada),
                // com fallback pro gps que iniciou a confirmação.
                const gpsFinal =
                    currentTracker.gps || gps;

                finishRoute(
                    imei,
                    gpsFinal,
                    onStopped,
                    paradoDesde
                );
            }
        }, STOP_CONFIRMATION_MS);

    return true;
}

/**
 * Finaliza a rota atual.
 */
function finishRoute(
    imei,
    gps,
    onStopped,
    stoppedAtISO = null
) {
    const tracker = createIfNotExists(imei);

    if (
        !tracker.movement.moving ||
        !tracker.movement.routeId
    ) {
        return {
            finished: false,
            route: null,
            stoppedLocation: null
        };
    }

    const route =
        tracker.routes.find(
            (item) =>
                item.id ===
                tracker.movement.routeId
        );

    if (!route) {
        tracker.movement.moving = false;
        tracker.movement.routeId = null;

        return {
            finished: false,
            route: null,
            stoppedLocation: null
        };
    }

    clearStopTimer(tracker);

    const agora = new Date();

    const fimDaRota =
        stoppedAtISO ||
        gpsTimeISO(gps);

    const stoppedLocation =
        cloneGPS(gps);

    route.endLocation =
        stoppedLocation;

    route.finishedAt =
        fimDaRota;

    route.durationSeconds =
        Math.max(
            0,
            Math.round(
                (
                    new Date(route.finishedAt).getTime() -
                    new Date(route.startedAt).getTime()
                ) / 1000
            )
        );

    // Caso o último GPS da rota ainda não seja
    // exatamente o ponto de parada, adicionamos.
    const ultimo =
        route.points[
        route.points.length - 1
        ];

    if (
        ultimo &&
        (
            ultimo.latitude !==
            stoppedLocation.latitude ||
            ultimo.longitude !==
            stoppedLocation.longitude
        )
    ) {
        route.points.push({
            ...stoppedLocation,
            timestamp:
                gps.dataUTC ||
                gps.data ||
                agora.toISOString()
        });
    }

    tracker.movement.moving = false;
    tracker.movement.routeId = null;
    tracker.movement.alarmPending = false;

    addStoppedLocation(
        imei,
        stoppedLocation,
        fimDaRota
    );

    // Fim de rota + nova localização parada — evento importante,
    // grava imediatamente em vez de esperar o debounce.
    persistence.flush();

    // Histórico permanente (relatórios).
    historyStore.appendRoute(route);

    if (typeof onStopped === "function") {
        onStopped(
            stoppedLocation,
            route
        );
    }

    return {
        finished: true,
        route,
        stoppedLocation
    };
}

/**
 * Retorna true se as duas posições são, na prática, o mesmo lugar
 * (dentro de SAME_LOCATION_RADIUS_KM). Usado para não empilhar
 * várias entradas de "localização parada" pro mesmo ponto.
 */
function isSameSpot(a, b) {
    if (!a || !b) {
        return false;
    }

    const lat1 = Number(a.latitude);
    const lon1 = Number(a.longitude);
    const lat2 = Number(b.latitude);
    const lon2 = Number(b.longitude);

    if (
        !Number.isFinite(lat1) ||
        !Number.isFinite(lon1) ||
        !Number.isFinite(lat2) ||
        !Number.isFinite(lon2)
    ) {
        return false;
    }

    return (
        distanceKm(lat1, lon1, lat2, lon2) <=
        SAME_LOCATION_RADIUS_KM
    );
}

/**
 * Confirma uma parada quando o rastreador NÃO está em uma rota
 * ativa — ou seja, o caso de "simplesmente ficou parado" (nunca
 * saiu do lugar, ou já estava parado desde antes do servidor
 * reiniciar). O caso "saiu de uma rota e parou" já é tratado por
 * registerPossibleStop() + finishRoute() acima.
 *
 * Mesma lógica de confirmação: o cronômetro de 5 minutos só é
 * iniciado uma vez, no primeiro sinal parado, e é cancelado assim
 * que um movimento real é detectado (ver clearIdleTimer, chamado
 * em startRoute e no tcpServer quando a velocidade indica
 * movimento). Isso garante que uma nova parada só é salva depois
 * que o rastreador realmente se moveu e ficou parado de novo por
 * pelo menos 5 minutos — e addStoppedLocation() já garante que,
 * se for essencialmente o mesmo lugar, a entrada é atualizada em
 * vez de duplicada.
 */
function registerIdleStop(imei, gps, onStopped) {
    const tracker = createIfNotExists(imei);

    // O caso "estava em rota e parou" tem seu próprio fluxo.
    if (tracker.movement.moving) {
        return false;
    }

    // Já existe uma confirmação de imobilidade em andamento.
    if (tracker.movement.idleTimer) {
        return true;
    }

    // Esse lugar já é a parada atual registrada — continuar parado
    // nele não é uma nova parada (evita atualizar `stoppedAt` a cada
    // 5 minutos com o veículo estacionado).
    if (isSameSpot(tracker.stoppedLocations[0], gps)) {
        return false;
    }

    const paradoDesde = gpsTimeISO(gps);

    tracker.movement.idleTimer =
        setTimeout(() => {
            const currentTracker =
                trackers.get(imei);

            if (!currentTracker) {
                return;
            }

            currentTracker.movement.idleTimer =
                null;

            // Entrou em movimento/rota nesse meio tempo? Não é
            // mais uma parada "solta", ignora.
            if (
                currentTracker.movement.moving
            ) {
                return;
            }

            // Usa a posição mais recente conhecida (pode ter
            // chegado GPS mais novo desde o sinal que iniciou essa
            // confirmação), com fallback pro gps original.
            const gpsFinal =
                currentTracker.gps || gps;

            const location =
                addStoppedLocation(
                    imei,
                    gpsFinal,
                    paradoDesde
                );

            // Evento importante — grava imediatamente.
            persistence.flush();

            if (typeof onStopped === "function") {
                onStopped(location);
            }
        }, STOP_CONFIRMATION_MS);

    return true;
}

/**
 * Cancela a confirmação de imobilidade em andamento (chamado
 * quando um movimento real é detectado).
 */
function clearIdleTimer(imei) {
    const tracker = trackers.get(imei);

    if (
        tracker &&
        tracker.movement.idleTimer
    ) {
        clearTimeout(
            tracker.movement.idleTimer
        );

        tracker.movement.idleTimer = null;
    }
}

/**
 * Guarda uma localização de parada.
 *
 * Se esse lugar já existe EM QUALQUER LUGAR da lista atual (dentro
 * de SAME_LOCATION_RADIUS_KM) — não só na entrada mais recente —
 * atualiza essa entrada e move ela pro topo (mais recente), em vez
 * de criar uma nova. Isso evita duplicar lugares visitados com
 * frequência (ex: casa, trabalho) só porque o rastreador esteve em
 * outro lugar no meio do caminho — a lista vira "últimos 10 lugares
 * distintos visitados", não "últimas 10 paradas em sequência".
 */
function addStoppedLocation(
    imei,
    gps,
    stoppedAtISO = new Date().toISOString()
) {
    const tracker = createIfNotExists(imei);

    const novaLocalizacao = cloneGPS(gps);
    const agora = stoppedAtISO;

    const existente =
        tracker.stoppedLocations.find(
            (location) =>
                isSameSpot(location, novaLocalizacao)
        );

    if (existente) {
        Object.assign(
            existente,
            novaLocalizacao,
            { stoppedAt: agora }
        );

        const indexAtual =
            tracker.stoppedLocations.indexOf(existente);

        if (indexAtual > 0) {
            tracker.stoppedLocations.splice(indexAtual, 1);
            tracker.stoppedLocations.unshift(existente);
        }

        return existente;
    }

    const location = {
        id:
            `${imei}-stop-${Date.now()}`,

        imei,

        ...novaLocalizacao,

        stoppedAt: agora
    };

    tracker.stoppedLocations.unshift(
        location
    );

    while (
        tracker.stoppedLocations.length >
        MAX_STOPPED_LOCATIONS
    ) {
        tracker.stoppedLocations.pop();
    }

    return location;
}

/**
 * Retorna a rota atual.
 */
function getCurrentRoute(tracker) {
    if (
        !tracker ||
        !tracker.movement.routeId
    ) {
        return null;
    }

    return (
        tracker.routes.find(
            (route) =>
                route.id ===
                tracker.movement.routeId
        ) || null
    );
}

/**
 * Cancela timer de parada.
 */
function clearStopTimer(tracker) {
    if (
        tracker &&
        tracker.movement &&
        tracker.movement.stopTimer
    ) {
        clearTimeout(
            tracker.movement.stopTimer
        );

        tracker.movement.stopTimer = null;
    }
}

function getTracker(imei) {
    return trackers.get(imei);
}

function getAllTrackers() {
    return [
        ...trackers.values()
    ];
}

function getStoppedLocations(imei) {
    const tracker =
        trackers.get(imei);

    if (!tracker) {
        return [];
    }

    return tracker.stoppedLocations.map(
        (location) => ({
            ...location
        })
    );
}

function getRoutes(imei) {
    const tracker =
        trackers.get(imei);

    if (!tracker) {
        return [];
    }

    // Só o resumo — os pontos completos de uma rota são obtidos em
    // /tracker/:imei/routes/:routeId (getRoute).
    return tracker.routes.map(
        ({ points, ...resumo }) => ({
            ...resumo,

            totalPoints:
                points.length
        })
    );
}

function getRoute(
    imei,
    routeId
) {
    const tracker =
        trackers.get(imei);

    if (!tracker) {
        return null;
    }

    return (
        tracker.routes.find(
            (route) =>
                route.id === routeId
        ) || null
    );
}

/**
 * Retorna os dados necessários para
 * sincronização do aplicativo.
 */
function getSyncData(imei) {
    const tracker =
        trackers.get(imei);

    if (!tracker) {
        return null;
    }

    hasValidAlarmPending(imei);

    return {
        imei: tracker.imei,

        online: tracker.online,

        lastSeen: tracker.lastSeen,

        gps: tracker.gps,

        heartbeat: tracker.heartbeat,

        deviceStatus: tracker.deviceStatus || {},

        movement: {
            moving:
                tracker.movement.moving,

            routeId:
                tracker.movement.routeId,

            alarmPending:
                tracker.movement.alarmPending,

            lastMovementAt:
                tracker.movement.lastMovementAt
        },

        stoppedLocations:
            getStoppedLocations(imei),

        routes:
            getRoutes(imei)
    };
}

/**
 * Distância entre dois pontos GPS.
 */
function distanceKm(
    lat1,
    lon1,
    lat2,
    lon2
) {
    const aLat = Number(lat1);
    const aLon = Number(lon1);
    const bLat = Number(lat2);
    const bLon = Number(lon2);

    if (
        !Number.isFinite(aLat) ||
        !Number.isFinite(aLon) ||
        !Number.isFinite(bLat) ||
        !Number.isFinite(bLon)
    ) {
        return 0;
    }

    const R = 6371;

    const dLat =
        toRadians(bLat - aLat);

    const dLon =
        toRadians(bLon - aLon);

    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRadians(aLat)) *
        Math.cos(toRadians(bLat)) *
        Math.sin(dLon / 2) ** 2;

    const c =
        2 *
        Math.atan2(
            Math.sqrt(a),
            Math.sqrt(1 - a)
        );

    return R * c;
}

function toRadians(value) {
    return (
        value *
        Math.PI /
        180
    );
}

function cloneGPS(gps) {
    if (!gps) {
        return null;
    }

    return {
        latitude:
            gps.latitude,

        longitude:
            gps.longitude,

        velocidade:
            gps.velocidade,

        satelites:
            gps.satelites,

        curso:
            gps.curso,

        gpsValido:
            gps.gpsValido,

        data:
            gps.data,

        dataUTC:
            gps.dataUTC
    };
}

/**
 * Remove referências circulares
 * e timers antes de enviar pela API.
 */
function toPublic(tracker) {
    if (!tracker) {
        return null;
    }

    // Expira o alarme pendente vencido antes de responder — senão o
    // app continuaria vendo `alarmPending: true` indefinidamente.
    hasValidAlarmPending(tracker.imei);

    // Fora da resposta: conexão, timers, histórico de eventos (tem
    // rota própria) e estado interno dos alertas.
    const {
        socket,
        movement,
        routes,
        events,
        alertState,
        ...publicData
    } = tracker;

    return {
        ...publicData,

        // Só o resumo das rotas (sem os pontos), pra resposta ficar
        // leve — o app consulta isso a cada 5 segundos.
        routes:
            getRoutes(tracker.imei),

        movement: {
            moving:
                movement.moving,

            alarmPending:
                movement.alarmPending,

            routeId:
                movement.routeId,

            lastMovementAt:
                movement.lastMovementAt,

            lastAlarmAt:
                movement.lastAlarmAt
        }
    };
}

// =====================================================================
// STATUS DO APARELHO, ALERTAS, CERCAS E EVENTOS
// =====================================================================

const MAX_EVENTS = 200;
const MAX_GEOFENCES = 20;

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

function defaultSettings() {
    return {
        speed: { enabled: false, limitKmh: 100 },
        ignition: { enabled: false, start: "22:00", end: "06:00" },
        offline: { enabled: false, minutes: 30 },
        powerCut: { enabled: true }
    };
}

function defaultAlertState() {
    return {
        speeding: false,
        offlineNotified: false,
        lastPowerCutAt: null,
        geofenceInside: {}
    };
}

function clampInteger(value, min, max, fallback) {
    const number = Number(value);

    if (value === null || value === "" || !Number.isFinite(number)) {
        return fallback;
    }

    return Math.min(max, Math.max(min, Math.round(number)));
}

/**
 * Valida as configurações de alerta. Campos ausentes ou inválidos
 * mantêm o valor de `base`.
 */
function sanitizeSettings(input, base) {
    const current = base || defaultSettings();
    const source = input && typeof input === "object" ? input : {};

    const section = (key) =>
        source[key] && typeof source[key] === "object"
            ? source[key]
            : {};

    const bool = (value, fallback) =>
        typeof value === "boolean" ? value : fallback;

    const time = (value, fallback) =>
        HHMM_REGEX.test(String(value)) ? String(value) : fallback;

    return {
        speed: {
            enabled: bool(section("speed").enabled, current.speed.enabled),
            limitKmh: clampInteger(section("speed").limitKmh, 10, 250, current.speed.limitKmh)
        },
        ignition: {
            enabled: bool(section("ignition").enabled, current.ignition.enabled),
            start: time(section("ignition").start, current.ignition.start),
            end: time(section("ignition").end, current.ignition.end)
        },
        offline: {
            enabled: bool(section("offline").enabled, current.offline.enabled),
            minutes: clampInteger(section("offline").minutes, 5, 1440, current.offline.minutes)
        },
        powerCut: {
            enabled: bool(section("powerCut").enabled, current.powerCut.enabled)
        }
    };
}

function getSettings(imei) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return null;
    }

    return sanitizeSettings(tracker.settings, defaultSettings());
}

function updateSettings(imei, patch) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return null;
    }

    tracker.settings = sanitizeSettings(patch, getSettings(imei));

    // Ligou/desligou o alerta de velocidade: recomeça do zero.
    tracker.alertState.speeding = false;

    persistence.flush();

    return getSettings(imei);
}

function sanitizeGeofence(input, base = {}) {
    const source = input && typeof input === "object" ? input : {};

    const name = String(source.name ?? base.name ?? "")
        .trim()
        .slice(0, 40);

    const latitude = Number(source.latitude ?? base.latitude);
    const longitude = Number(source.longitude ?? base.longitude);
    const radiusMeters = Math.round(
        Number(source.radiusMeters ?? base.radiusMeters)
    );

    if (!name) {
        return { error: "Informe o nome da cerca." };
    }

    if (
        !Number.isFinite(latitude) ||
        latitude < -90 ||
        latitude > 90 ||
        !Number.isFinite(longitude) ||
        longitude < -180 ||
        longitude > 180
    ) {
        return { error: "Coordenadas inválidas." };
    }

    if (
        !Number.isFinite(radiusMeters) ||
        radiusMeters < 50 ||
        radiusMeters > 50000
    ) {
        return { error: "O raio deve ficar entre 50 m e 50 km." };
    }

    const bool = (value, fallback) =>
        typeof value === "boolean" ? value : fallback;

    return {
        value: {
            name,
            latitude,
            longitude,
            radiusMeters,
            notifyEnter: bool(source.notifyEnter, base.notifyEnter ?? true),
            notifyExit: bool(source.notifyExit, base.notifyExit ?? true)
        }
    };
}

function getGeofences(imei) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return null;
    }

    return (tracker.geofences || []).map((fence) => ({ ...fence }));
}

function addGeofence(imei, input) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return { error: "Tracker não encontrado", notFound: true };
    }

    if (tracker.geofences.length >= MAX_GEOFENCES) {
        return { error: `Limite de ${MAX_GEOFENCES} cercas por rastreador.` };
    }

    const result = sanitizeGeofence(input);

    if (result.error) {
        return result;
    }

    const fence = {
        id: `gf-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
        ...result.value,
        createdAt: new Date().toISOString()
    };

    tracker.geofences.push(fence);

    persistence.flush();

    return { value: { ...fence } };
}

function updateGeofence(imei, id, input) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return { error: "Tracker não encontrado", notFound: true };
    }

    const fence = tracker.geofences.find((item) => item.id === id);

    if (!fence) {
        return { error: "Cerca não encontrada", notFound: true };
    }

    const result = sanitizeGeofence(input, fence);

    if (result.error) {
        return result;
    }

    const moved =
        result.value.latitude !== fence.latitude ||
        result.value.longitude !== fence.longitude ||
        result.value.radiusMeters !== fence.radiusMeters;

    Object.assign(fence, result.value);

    // Mudou de lugar/tamanho: a próxima posição só registra se o
    // veículo está dentro ou fora, sem gerar alerta.
    if (moved) {
        delete tracker.alertState.geofenceInside[id];
    }

    persistence.flush();

    return { value: { ...fence } };
}

function deleteGeofence(imei, id) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return false;
    }

    const index = tracker.geofences.findIndex((item) => item.id === id);

    if (index === -1) {
        return false;
    }

    tracker.geofences.splice(index, 1);
    delete tracker.alertState.geofenceInside[id];

    persistence.flush();

    return true;
}

function addEvent(imei, event) {
    const tracker = createIfNotExists(imei);

    const saved = {
        id: `${imei}-evt-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
        imei,
        createdAt: new Date().toISOString(),
        type: event.type,
        title: event.title,
        message: event.message,
        latitude: event.latitude ?? null,
        longitude: event.longitude ?? null,
        data: event.data ?? null
    };

    tracker.events.unshift(saved);

    while (tracker.events.length > MAX_EVENTS) {
        tracker.events.pop();
    }

    persistence.flush();

    return { ...saved };
}

/**
 * Eventos mais recentes primeiro. `since` (ISO) devolve só os criados
 * depois desse horário.
 */
function getEvents(imei, { limit = 50, since = null } = {}) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return null;
    }

    const sinceMs = since ? Date.parse(since) : NaN;

    const list = Number.isFinite(sinceMs)
        ? tracker.events.filter(
            (event) => Date.parse(event.createdAt) > sinceMs
        )
        : tracker.events;

    return list.slice(0, limit).map((event) => ({ ...event }));
}

/**
 * Atualiza o status do aparelho (ignição, energia, relé, tensão,
 * GSM...). Valores null/undefined mantêm o anterior. Retorna o
 * estado de antes e o de agora (o motor de alertas compara os dois).
 */
function updateDeviceStatus(imei, patch) {
    const tracker = createIfNotExists(imei);

    const previous = { ...(tracker.deviceStatus || {}) };
    const next = { ...previous };

    Object.entries(patch).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
            next[key] = value;
        }
    });

    const agora = new Date().toISOString();

    if (previous.acc !== undefined && next.acc !== previous.acc) {
        next.accChangedAt = agora;
    }

    next.updatedAt = agora;

    tracker.deviceStatus = next;

    persistence.schedule();

    return { previous, current: { ...next } };
}

function getDeviceStatus(imei) {
    const tracker = trackers.get(imei);

    return tracker ? { ...(tracker.deviceStatus || {}) } : null;
}

/** Estado interno (mutável) do motor de alertas. */
function getAlertState(imei) {
    const tracker = trackers.get(imei);

    if (!tracker) {
        return null;
    }

    if (!tracker.alertState) {
        tracker.alertState = defaultAlertState();
    }

    return tracker.alertState;
}

function saveSoon() {
    persistence.schedule();
}

module.exports = {
    initialize,

    setSocket,
    disconnect,

    updateGPS,
    updateHeartbeat,

    registerAlarm,
    hasValidAlarmPending,

    isMovingSpeed,
    isValidFix,
    isEventoAtrasado,
    isAnteriorAUltimaPosicao,
    touch,

    startRoute,
    addRoutePoint,
    registerPossibleStop,
    finishRoute,

    registerIdleStop,
    clearIdleTimer,

    addStoppedLocation,

    getTracker,
    getAllTrackers,

    getStoppedLocations,
    getRoutes,
    getRoute,

    getCurrentRoute,

    getSyncData,

    toPublic,

    distanceKm,
    saveSoon,

    getSettings,
    updateSettings,

    getGeofences,
    addGeofence,
    updateGeofence,
    deleteGeofence,

    addEvent,
    getEvents,

    updateDeviceStatus,
    getDeviceStatus,
    getAlertState
};