// tcp/tcpServer.js

const net = require("net");

const parsePacket =
    require("../parser");

const trackerStore =
    require("../data/trackerStore");

const alertEngine =
    require("../alerts/alertEngine");

const {
    buildAck
} = require("../utils/response");

function createTcpServer(
    port,
    realtime
) {
    // Motor de alertas (velocidade, ignição, cercas, sem
    // comunicação, corte de alimentação) usa o WebSocket pra avisar
    // o app na hora.
    alertEngine.attachRealtime(realtime);
    alertEngine.startOfflineMonitor();

    const server =
        net.createServer(
            (socket) => {
                let imeiAtual = null;

                console.log(
                    "Cliente conectado:",
                    socket.remoteAddress
                );

                realtime?.broadcastTerminal(
                    `Cliente conectado: ${socket.remoteAddress}`
                );

                socket.on(
                    "data",
                    (data) => {
                        let info;

                        // =====================================================
                        // FILTRO INICIAL
                        // =====================================================

                        if (
                            data.length < 2 ||
                            !(
                                (
                                    data[0] ===
                                    0x78 &&
                                    data[1] ===
                                    0x78
                                ) ||
                                (
                                    data[0] ===
                                    0x79 &&
                                    data[1] ===
                                    0x79
                                )
                            )
                        ) {
                            return;
                        }

                        // =====================================================
                        // PARSER
                        // =====================================================

                        try {
                            info =
                                parsePacket(
                                    data
                                );
                        } catch (
                        err
                        ) {
                            console.error(
                                "Erro ao interpretar pacote:",
                                err.message
                            );

                            realtime?.broadcastTerminal(
                                `Erro ao interpretar pacote: ${err.message}`
                            );

                            return;
                        }

                        // =====================================================
                        // TIPOS PERMITIDOS
                        // =====================================================

                        const tiposPermitidos =
                            [
                                "LOGIN",
                                "GPS",
                                "HEARTBEAT",
                                "ALARME",
                                "EVENTO"
                            ];

                        if (
                            !tiposPermitidos.includes(
                                info.tipo
                            )
                        ) {
                            return;
                        }

                        // =====================================================
                        // TERMINAL
                        // =====================================================

                        const pacoteHex =
                            data
                                .toString(
                                    "hex"
                                )
                                .toUpperCase();

                        console.log("");

                        console.log(
                            "========== PACOTE =========="
                        );

                        console.log(
                            "Tipo:",
                            info.tipo
                        );

                        console.log(
                            "Protocolo:",
                            info.protocolo
                        );

                        console.log(
                            "Tamanho:",
                            data.length
                        );

                        console.log(
                            "============================"
                        );

                        realtime?.broadcastTerminal(
                            "========== PACOTE =========="
                        );

                        realtime?.broadcastTerminal(
                            `Tipo: ${info.tipo}`
                        );

                        realtime?.broadcastTerminal(
                            `Protocolo: ${info.protocolo}`
                        );

                        realtime?.broadcastTerminal(
                            `Tamanho: ${data.length}`
                        );

                        console.log(
                            "HEX:"
                        );

                        console.log(
                            pacoteHex
                        );

                        realtime?.broadcastTerminal(
                            `HEX: ${pacoteHex}`
                        );

                        console.log("");

                        const infoTerminal =
                            formatarInfoParaTerminal(
                                info
                            );

                        console.log(
                            infoTerminal
                        );

                        realtime?.broadcastTerminal(
                            infoTerminal
                        );

                        // =====================================================
                        // TRATAMENTO
                        // =====================================================

                        switch (
                        info.tipo
                        ) {
                            // =================================================
                            // LOGIN
                            // =================================================

                            case "LOGIN":
                                imeiAtual =
                                    info.imei;

                                trackerStore.setSocket(
                                    imeiAtual,
                                    socket
                                );

                                socket.write(
                                    buildAck(
                                        0x01,
                                        info.serial
                                    )
                                );

                                console.log(
                                    "LOGIN aceito. IMEI:",
                                    imeiAtual
                                );

                                realtime?.broadcastTerminal(
                                    `LOGIN aceito. IMEI: ${imeiAtual}`
                                );

                                break;

                            // =================================================
                            // GPS
                            // =================================================

                            case "GPS":
                                if (
                                    !imeiAtual
                                ) {
                                    console.warn(
                                        "Pacote GPS recebido antes do LOGIN."
                                    );

                                    break;
                                }

                                const gps =
                                {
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

                                // ---------------------------------------------
                                // Pacote atrasado? (reenvio de buffer)
                                // ---------------------------------------------
                                //
                                // Descarta pacotes antigos demais (buffer
                                // do rastreador) ou fora de ordem (mais
                                // antigos que a última posição aceita):
                                // não atualizam a posição, não vão pro app
                                // e não disparam rota/parada.
                                //

                                const pacoteAtrasado =
                                    trackerStore.isEventoAtrasado(
                                        gps.dataUTC
                                    ) ||
                                    trackerStore.isAnteriorAUltimaPosicao(
                                        imeiAtual,
                                        gps.dataUTC
                                    );

                                if (pacoteAtrasado) {
                                    trackerStore.touch(
                                        imeiAtual
                                    );

                                    console.log(
                                        "📼 Pacote GPS atrasado descartado:",
                                        gps.dataUTC
                                    );

                                    realtime?.broadcastTerminal(
                                        `📼 Pacote GPS atrasado descartado: ${gps.dataUTC}`
                                    );

                                    break;
                                }

                                // ---------------------------------------------
                                // GPS sem fix válido? (sem satélite)
                                // ---------------------------------------------
                                //
                                // Coordenadas sem fix são velhas ou zeradas:
                                // não viram a posição atual nem ponto de rota.
                                //

                                if (
                                    !trackerStore.isValidFix(
                                        gps
                                    )
                                ) {
                                    trackerStore.touch(
                                        imeiAtual
                                    );

                                    console.log(
                                        "🛰️ GPS sem fix válido ignorado:",
                                        gps.dataUTC
                                    );

                                    realtime?.broadcastTerminal(
                                        `🛰️ GPS sem fix válido ignorado: ${gps.dataUTC}`
                                    );

                                    break;
                                }

                                // ---------------------------------------------
                                // Atualiza última posição
                                // ---------------------------------------------

                                trackerStore.updateGPS(
                                    imeiAtual,
                                    gps
                                );

                                // Alertas de velocidade e de cercas.
                                alertEngine.handleGps(
                                    imeiAtual,
                                    gps
                                );

                                // ---------------------------------------------
                                // Envia localização em tempo real
                                // ---------------------------------------------

                                realtime?.broadcastLocation(
                                    imeiAtual,
                                    gps
                                );

                                // ---------------------------------------------
                                // Verifica velocidade
                                // ---------------------------------------------

                                const velocidade =
                                    Number(
                                        gps.velocidade
                                    );

                                const estaMovendo =
                                    trackerStore.isMovingSpeed(
                                        velocidade
                                    );

                                const tracker =
                                    trackerStore.getTracker(
                                        imeiAtual
                                    );

                                // ---------------------------------------------
                                // MOVIMENTO
                                // ---------------------------------------------

                                if (
                                    estaMovendo
                                ) {
                                    // Movimento real detectado — cancela
                                    // qualquer confirmação de "ficou
                                    // parado" em andamento, mesmo que
                                    // isso ainda não abra uma rota (ex:
                                    // sem alarme de vibração confirmando).
                                    trackerStore.clearIdleTimer(
                                        imeiAtual
                                    );

                                    // Se ainda não estava em uma rota,
                                    // só começa agora se esse movimento
                                    // foi "confirmado" por um alarme de
                                    // vibração recente. Velocidade de
                                    // GPS sozinha (sem alarme) NÃO abre
                                    // rota — evita rotas falsas por
                                    // ruído de GPS com o veículo parado.
                                    if (
                                        !tracker
                                            .movement
                                            .moving
                                    ) {
                                        if (
                                            trackerStore.hasValidAlarmPending(
                                                imeiAtual
                                            )
                                        ) {
                                            const resultado =
                                                trackerStore.startRoute(
                                                    imeiAtual,
                                                    gps,
                                                    "ALARM_AND_SPEED"
                                                );

                                            if (
                                                resultado.started
                                            ) {
                                                console.log(
                                                    "🚗 ROTA INICIADA:",
                                                    resultado
                                                        .route
                                                        .id
                                                );

                                                realtime?.broadcastTerminal(
                                                    `🚗 ROTA INICIADA: ${resultado.route.id}`
                                                );

                                                realtime?.broadcastRouteStarted(
                                                    imeiAtual,
                                                    resultado.route
                                                );

                                                realtime?.broadcastMovement(
                                                    imeiAtual,
                                                    true,
                                                    resultado
                                                        .route
                                                        .id
                                                );
                                            }
                                        } else {
                                            console.log(
                                                "Velocidade detectada sem alarme de vibração prévio — rota não iniciada."
                                            );

                                            realtime?.broadcastTerminal(
                                                "Velocidade detectada sem alarme de vibração prévio — rota não iniciada."
                                            );
                                        }
                                    }

                                    // Adiciona ponto à rota (só tem
                                    // efeito se já estiver em uma rota
                                    // ativa — se a rota não foi aberta
                                    // acima, isso é um no-op).
                                    const pontoResultado =
                                        trackerStore.addRoutePoint(
                                            imeiAtual,
                                            gps
                                        );

                                    if (
                                        pontoResultado.added
                                    ) {
                                        realtime?.broadcastRoutePoint(
                                            imeiAtual,

                                            pontoResultado
                                                .route
                                                .id,

                                            pontoResultado
                                                .point
                                        );
                                    }
                                }

                                // ---------------------------------------------
                                // VELOCIDADE ZERO
                                // ---------------------------------------------

                                else {
                                    if (
                                        tracker
                                            ?.movement
                                            .moving
                                    ) {
                                        // Estava em rota e parou: fluxo
                                        // existente (finaliza a rota e
                                        // salva a localização parada).
                                        trackerStore.registerPossibleStop(
                                            imeiAtual,
                                            gps,

                                            (
                                                stoppedLocation,
                                                route
                                            ) => {
                                                console.log(
                                                    "🛑 ROTA FINALIZADA:",
                                                    route.id
                                                );

                                                realtime?.broadcastTerminal(
                                                    `🛑 ROTA FINALIZADA: ${route.id}`
                                                );

                                                realtime?.broadcastRouteFinished(
                                                    imeiAtual,
                                                    route
                                                );

                                                realtime?.broadcastStoppedLocation(
                                                    imeiAtual,
                                                    stoppedLocation
                                                );

                                                realtime?.broadcastMovement(
                                                    imeiAtual,
                                                    false,
                                                    null
                                                );
                                            }
                                        );
                                    } else {
                                        // Simplesmente ficou parado (não
                                        // estava em rota): confirma após
                                        // 5 minutos parado e salva a
                                        // localização (deduplicada, se
                                        // for o mesmo lugar de antes).
                                        trackerStore.registerIdleStop(
                                            imeiAtual,
                                            gps,

                                            (stoppedLocation) => {
                                                console.log(
                                                    "📍 LOCALIZAÇÃO PARADA REGISTRADA:",
                                                    stoppedLocation.id
                                                );

                                                realtime?.broadcastTerminal(
                                                    `📍 Localização parada registrada: ${stoppedLocation.latitude}, ${stoppedLocation.longitude}`
                                                );

                                                realtime?.broadcastStoppedLocation(
                                                    imeiAtual,
                                                    stoppedLocation
                                                );
                                            }
                                        );
                                    }
                                }

                                break;

                            // =================================================
                            // HEARTBEAT
                            // =================================================

                            case "HEARTBEAT":
                                if (
                                    imeiAtual
                                ) {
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
                                        imeiAtual,
                                        heartbeat
                                    );

                                    // Ignição, alimentação, relé,
                                    // tensão e GSM (+ alertas).
                                    alertEngine.handleDeviceStatus(
                                        imeiAtual,
                                        info.terminal,
                                        {
                                            voltageLevel:
                                                info.nivelVoltagem,

                                            gsmLevel:
                                                info.nivelGsm
                                        }
                                    );

                                    realtime?.broadcastStatus(
                                        imeiAtual,
                                        {
                                            ...heartbeat,

                                            deviceStatus:
                                                trackerStore.getDeviceStatus(
                                                    imeiAtual
                                                )
                                        }
                                    );
                                }

                                socket.write(
                                    buildAck(
                                        0x13,
                                        info.serial
                                    )
                                );

                                console.log(
                                    "ACK HEARTBEAT enviado."
                                );

                                realtime?.broadcastTerminal(
                                    "ACK HEARTBEAT enviado."
                                );

                                break;

                            // =================================================
                            // ALARME / 0x16
                            // =================================================

                            case "ALARME":
                                console.log(
                                    "🚨 PACOTE ALARME RECEBIDO."
                                );

                                console.log(
                                    "IMEI:",
                                    imeiAtual
                                );

                                console.log(
                                    "Alarme:",
                                    info.alarmeDescricao
                                );

                                console.log(
                                    "Data:",
                                    info.data
                                );

                                realtime?.broadcastTerminal(
                                    "🚨 PACOTE ALARME RECEBIDO."
                                );

                                realtime?.broadcastTerminal(
                                    `IMEI: ${imeiAtual}`
                                );

                                realtime?.broadcastTerminal(
                                    `Alarme: ${info.alarmeDescricao}`
                                );

                                realtime?.broadcastTerminal(
                                    `Data: ${info.data}`
                                );

                                // ---------------------------------------------
                                // Registra alarme no servidor
                                // ---------------------------------------------
                                //
                                // Se for um alarme atrasado (buffer), não
                                // registramos como "pendente" — ele não deve
                                // ser usado pra confirmar movimento agora,
                                // nem abrir rota abaixo.
                                //

                                const alarmeAtrasado =
                                    trackerStore.isEventoAtrasado(
                                        info.dataUTC
                                    );

                                if (alarmeAtrasado) {
                                    console.log(
                                        "📼 Pacote ALARME atrasado descartado:",
                                        info.dataUTC
                                    );

                                    realtime?.broadcastTerminal(
                                        `📼 Pacote ALARME atrasado descartado: ${info.dataUTC}`
                                    );
                                }

                                if (
                                    imeiAtual &&
                                    !alarmeAtrasado
                                ) {
                                    trackerStore.registerAlarm(
                                        imeiAtual,
                                        info
                                    );

                                    // Histórico de alarmes + alerta de
                                    // corte de alimentação.
                                    alertEngine.handleAlarm(
                                        imeiAtual,
                                        info
                                    );
                                }

                                // ---------------------------------------------
                                // Envia alarme para o app
                                // (alarme atrasado não vai pro app)
                                // ---------------------------------------------

                                if (
                                    imeiAtual &&
                                    !alarmeAtrasado
                                ) {
                                    realtime?.broadcastAlarm(
                                        imeiAtual,
                                        info
                                    );
                                }

                                // ---------------------------------------------
                                // Se o próprio alarme já possui velocidade
                                // suficiente, podemos iniciar a rota.
                                // (Pulado se o alarme for atrasado — não
                                // representa movimento acontecendo agora.)
                                // ---------------------------------------------

                                if (
                                    imeiAtual &&
                                    !alarmeAtrasado
                                ) {
                                    const velocidadeAlarme =
                                        Number(
                                            info.velocidade
                                        );

                                    if (
                                        trackerStore.isValidFix(
                                            info
                                        ) &&
                                        trackerStore.isMovingSpeed(
                                            velocidadeAlarme
                                        )
                                    ) {
                                        const gpsAlarme =
                                        {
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

                                        const resultado =
                                            trackerStore.startRoute(
                                                imeiAtual,
                                                gpsAlarme,
                                                "ALARM"
                                            );

                                        if (
                                            resultado.started
                                        ) {
                                            realtime?.broadcastRouteStarted(
                                                imeiAtual,
                                                resultado.route
                                            );

                                            realtime?.broadcastMovement(
                                                imeiAtual,
                                                true,
                                                resultado
                                                    .route
                                                    .id
                                            );

                                            realtime?.broadcastTerminal(
                                                `🚗 Movimento detectado pelo alarme: rota ${resultado.route.id}`
                                            );
                                        }
                                    }
                                }

                                // ---------------------------------------------
                                // ACK DO ALARME
                                // ---------------------------------------------

                                socket.write(
                                    buildAck(
                                        0x16,
                                        info.serial
                                    )
                                );

                                realtime?.broadcastTerminal(
                                    "ACK ALARME enviado."
                                );

                                break;

                            // =================================================
                            // EVENTO
                            // =================================================

                            case "EVENTO":
                                console.log(
                                    "Pacote EVENTO recebido."
                                );

                                realtime?.broadcastTerminal(
                                    "Pacote EVENTO recebido."
                                );

                                break;
                        }
                    }
                );

                // =========================================================
                // DESCONEXÃO
                // =========================================================

                socket.on(
                    "close",
                    () => {
                        console.log(
                            "Cliente desconectado:",
                            socket.remoteAddress
                        );

                        realtime?.broadcastTerminal(
                            `Cliente desconectado: ${socket.remoteAddress}`
                        );

                        if (
                            imeiAtual
                        ) {
                            trackerStore.disconnect(
                                imeiAtual
                            );

                            realtime?.broadcastOffline(
                                imeiAtual
                            );
                        }
                    }
                );

                // =========================================================
                // ERRO
                // =========================================================

                socket.on(
                    "error",
                    (err) => {
                        console.error(
                            "Erro no socket:",
                            err.message
                        );

                        realtime?.broadcastTerminal(
                            `Erro no socket: ${err.message}`
                        );
                    }
                );
            }
        );

    // =============================================================
    // SERVIDOR TCP
    // =============================================================

    server.listen(
        port,
        () => {
            console.log(
                `Servidor TCP ouvindo na porta ${port}`
            );

            realtime?.broadcastTerminal(
                `Servidor TCP ouvindo na porta ${port}`
            );
        }
    );

    return server;
}

// =============================================================
// FORMATA OBJETO
// =============================================================

function formatarInfoParaTerminal(
    info
) {
    const linhas = ["{"];

    const entradas =
        Object.entries(info);

    entradas.forEach(
        (
            [chave, valor],
            index
        ) => {
            let valorFormatado;

            if (
                Buffer.isBuffer(
                    valor
                )
            ) {
                valorFormatado =
                    `<Buffer ${valor
                        .toString("hex")
                        .match(
                            /.{1,2}/g
                        )
                        ?.join(" ") || ""
                    }>`;
            } else if (
                typeof valor ===
                "string"
            ) {
                valorFormatado =
                    `'${valor}'`;
            } else if (
                typeof valor ===
                "number"
            ) {
                valorFormatado =
                    String(valor);
            } else if (
                typeof valor ===
                "boolean"
            ) {
                valorFormatado =
                    String(valor);
            } else if (
                valor === null
            ) {
                valorFormatado =
                    "null";
            } else if (
                valor === undefined
            ) {
                valorFormatado =
                    "undefined";
            } else {
                try {
                    valorFormatado =
                        JSON.stringify(
                            valor
                        );
                } catch {
                    valorFormatado =
                        String(valor);
                }
            }

            const virgula =
                index <
                    entradas.length - 1
                    ? ","
                    : "";

            linhas.push(
                `  ${chave}: ${valorFormatado}${virgula}`
            );
        }
    );

    linhas.push("}");

    return linhas.join(
        "\n"
    );
}

module.exports =
    createTcpServer;