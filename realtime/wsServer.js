// realtime/wsServer.js

const crypto = require("crypto");

const WebSocket = require("ws");

const sessionStore = require("../auth/sessionStore");
const userTrackerStore = require("../data/userTrackerStore");

const {
    ehAcessoInternoPermitido,
    contextoDoPedido,
} = require("../auth/security");

/**
 * Comparação em tempo constante (usada só no caminho da API key do
 * aplicativo — o token de sessão é procurado por hash, em O(1)).
 */
function iguaisEmTempoConstante(a, b) {
    const ha = crypto.createHash("sha256").update(String(a)).digest();
    const hb = crypto.createHash("sha256").update(String(b)).digest();

    return crypto.timingSafeEqual(ha, hb);
}

function recusar(socket, statusLinha) {
    socket.write(
        `HTTP/1.1 ${statusLinha}\r\n` +
        "Connection: close\r\n" +
        "\r\n"
    );

    socket.destroy();
}

function createWsServer(httpServer) {
    const wss =
        new WebSocket.Server({
            noServer: true
        });

    // =========================================================
    // UPGRADE HTTP -> WEBSOCKET
    // =========================================================

    httpServer.on(
        "upgrade",
        (req, socket, head) => {
            let requestUrl;

            try {
                requestUrl =
                    new URL(
                        req.url,
                        `http://${req.headers.host || "localhost"}`
                    );
            } catch (error) {
                console.error(
                    "[WS] URL inválida:",
                    error.message
                );

                socket.destroy();
                return;
            }

            if (
                requestUrl.pathname !==
                "/ws"
            ) {
                socket.destroy();
                return;
            }

            if (!process.env.API_KEY) {
                console.warn(
                    "[WS] API_KEY não está definida."
                );

                recusar(
                    socket,
                    "500 Internal Server Error"
                );

                return;
            }

            // ---------------------------------------------------------
            // ORIGEM
            // ---------------------------------------------------------
            //
            // WebSocket não respeita CORS: qualquer site aberto no
            // navegador poderia tentar abrir um socket aqui. Por isso
            // conferimos o header Origin na mão. Clientes nativos (o
            // aplicativo) não mandam Origin e continuam passando.

            const origem = req.headers.origin;

            if (origem) {
                let origemHost = null;

                try {
                    origemHost = new URL(origem).host;
                } catch {
                    origemHost = null;
                }

                if (
                    !origemHost ||
                    origemHost !== req.headers.host
                ) {
                    console.warn(
                        "[WS] Origem recusada:",
                        origem
                    );

                    recusar(socket, "403 Forbidden");
                    return;
                }
            }

            // ---------------------------------------------------------
            // AUTENTICAÇÃO
            // ---------------------------------------------------------
            //
            // Dois caminhos aceitos:
            //   token=...  -> sessão criada pela tela de login (monitor)
            //   apiKey=... -> chave direta (aplicativo Cavalleta Connect)

            // Mesmo helper usado pelas rotas Express (login, /api): o
            // IP calculado aqui é o MESMO que o login viu, mesmo
            // quando há um proxy no meio (ver TRUST_PROXY no .env).
            // Sem isso, sessão e WebSocket enxergariam IPs diferentes
            // e toda sessão cairia na hora de conectar.
            const contexto = contextoDoPedido(req);

            const tokenEnviado =
                requestUrl.searchParams.get("token");

            let autenticado = false;

            // Sessão do painel web (null = aplicativo pela API key).
            let sessaoWs = null;

            if (tokenEnviado) {
                // O token de sessão é do monitor, e o monitor agora só
                // vive na rede interna. Mesmo que um token vaze, ele
                // não abre o WebSocket vindo de fora.
                if (!ehAcessoInternoPermitido(contexto.ip)) {
                    console.warn(
                        "[WS] Token de sessão recusado fora da rede interna:",
                        contexto.ip
                    );

                    recusar(socket, "403 Forbidden");
                    return;
                }

                const sessao =
                    sessionStore.validarToken(
                        tokenEnviado,
                        contexto
                    );

                if (!sessao) {
                    recusar(socket, "401 Unauthorized");
                    return;
                }

                sessaoWs = sessao;
                autenticado = true;
            }

            if (!autenticado) {
                const apiKeyEnviada =
                    requestUrl.searchParams.get("apiKey") ||
                    req.headers["x-api-key"];

                const formatoOk =
                    typeof apiKeyEnviada === "string" &&
                    apiKeyEnviada.length > 0 &&
                    apiKeyEnviada.length <= 512;

                if (
                    !formatoOk ||
                    !iguaisEmTempoConstante(
                        apiKeyEnviada,
                        process.env.API_KEY
                    )
                ) {
                    recusar(socket, "401 Unauthorized");
                    return;
                }

                autenticado = true;
            }

            wss.handleUpgrade(
                req,
                socket,
                head,
                (ws) => {
                    ws.requestUrl =
                        requestUrl;

                    ws.sessao =
                        sessaoWs;

                    wss.emit(
                        "connection",
                        ws,
                        req
                    );
                }
            );
        }
    );

    // =========================================================
    // CLIENTE CONECTADO
    // =========================================================

    wss.on(
        "connection",
        (ws, req) => {
            let requestUrl;

            try {
                requestUrl =
                    ws.requestUrl ||
                    new URL(
                        req.url,
                        `http://${req.headers.host || "localhost"}`
                    );
            } catch (error) {
                console.error(
                    "[WS] URL inválida:",
                    error.message
                );

                ws.close();
                return;
            }

            ws.imeiFiltro =
                requestUrl.searchParams.get(
                    "imei"
                ) || null;

            console.log(
                "Cliente WebSocket conectado. Filtro IMEI:",
                ws.imeiFiltro ||
                "todos"
            );

            ws.send(
                JSON.stringify({
                    tipo:
                        "CONECTADO",

                    imei:
                        ws.imeiFiltro ||
                        "todos"
                })
            );

            ws.on(
                "close",
                () => {
                    console.log(
                        "Cliente WebSocket desconectado"
                    );
                }
            );

            ws.on(
                "error",
                (err) => {
                    console.error(
                        "Erro no WebSocket:",
                        err.message
                    );
                }
            );
        }
    );

    // =========================================================
    // ENVIA PARA CLIENTES INTERESSADOS
    // =========================================================

    // Sessão do painel web com perfil "usuario": só recebe os
    // rastreadores da própria lista e não vê o terminal do servidor
    // (que mostra todos). Aplicativo e admin recebem tudo.
    function ehRestrito(client) {
        return Boolean(
            client.sessao &&
            client.sessao.perfil !== "admin"
        );
    }

    // Sessão do painel derrubada (conta bloqueada, excluída ou com o
    // perfil trocado na tela Usuários, senha trocada, logout): a conexão
    // fecha em vez de continuar recebendo.
    function sessaoEncerrada(client) {
        if (!client.sessao || sessionStore.ativa(client.sessao)) {
            return false;
        }

        try {
            client.close(4001, "Sessão encerrada");
        } catch {
            /* já fechando */
        }

        return true;
    }

    function enviarParaInteressados(
        imei,
        mensagem
    ) {
        const payload =
            JSON.stringify(
                mensagem
            );

        wss.clients.forEach(
            (client) => {
                if (
                    client.readyState !==
                    WebSocket.OPEN
                ) {
                    return;
                }

                if (sessaoEncerrada(client)) {
                    return;
                }

                if (
                    imei &&
                    client.imeiFiltro &&
                    client.imeiFiltro !==
                    imei
                ) {
                    return;
                }

                if (
                    ehRestrito(client) &&
                    (
                        !imei ||
                        !userTrackerStore.temImei(
                            client.sessao.usuario,
                            imei
                        )
                    )
                ) {
                    return;
                }

                try {
                    client.send(
                        payload
                    );
                } catch (error) {
                    console.error(
                        "[WS] Erro ao enviar mensagem:",
                        error.message
                    );
                }
            }
        );
    }

    // =========================================================
    // LOCATION
    // =========================================================

    function broadcastLocation(
        imei,
        gps
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "LOCATION",

                imei,

                ...gps
            }
        );
    }

    // =========================================================
    // STATUS
    // =========================================================

    function broadcastStatus(
        imei,
        status
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "STATUS",

                imei,

                online:
                    true,

                ...status
            }
        );
    }

    // =========================================================
    // OFFLINE
    // =========================================================

    function broadcastOffline(
        imei
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "STATUS",

                imei,

                online:
                    false
            }
        );
    }

    // =========================================================
    // ALARME
    // =========================================================

    function broadcastAlarm(
        imei,
        alarme
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "ALARM",

                imei,

                codigoAlarme:
                    alarme.codigoAlarme,

                alarme:
                    alarme.alarme,

                alarmeDescricao:
                    alarme.alarmeDescricao,

                data:
                    alarme.data,

                dataUTC:
                    alarme.dataUTC,

                latitude:
                    alarme.latitude,

                longitude:
                    alarme.longitude,

                velocidade:
                    alarme.velocidade,

                accLigado:
                    alarme.accLigado,

                defesaAtivada:
                    alarme.defesaAtivada,

                carregando:
                    alarme.carregando
            }
        );
    }

    // =========================================================
    // ROTA INICIADA
    // =========================================================

    function broadcastRouteStarted(
        imei,
        route
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "ROUTE_STARTED",

                imei,

                routeId:
                    route.id,

                startedAt:
                    route.startedAt,

                startLocation:
                    route.startLocation,

                startSource:
                    route.startSource
            }
        );
    }

    // =========================================================
    // PONTO DA ROTA
    // =========================================================

    function broadcastRoutePoint(
        imei,
        routeId,
        point
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "ROUTE_POINT",

                imei,

                routeId,

                point
            }
        );
    }

    // =========================================================
    // ROTA FINALIZADA
    // =========================================================

    function broadcastRouteFinished(
        imei,
        route
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "ROUTE_FINISHED",

                imei,

                routeId:
                    route.id,

                startedAt:
                    route.startedAt,

                finishedAt:
                    route.finishedAt,

                startLocation:
                    route.startLocation,

                endLocation:
                    route.endLocation,

                distanceKm:
                    route.distanceKm,

                durationSeconds:
                    route.durationSeconds,

                maxSpeed:
                    route.maxSpeed,

                totalPoints:
                    route.points.length
            }
        );
    }

    // =========================================================
    // LOCALIZAÇÃO PARADA
    // =========================================================

    function broadcastStoppedLocation(
        imei,
        location
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "STOPPED_LOCATION",

                imei,

                location
            }
        );
    }

    // =========================================================
    // MOVIMENTO
    // =========================================================

    function broadcastMovement(
        imei,
        moving,
        routeId = null
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "MOVEMENT",

                imei,

                moving,

                routeId
            }
        );
    }

    // =========================================================
    // EVENTO (alertas e alarmes)
    // =========================================================

    function broadcastEvent(
        imei,
        event
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "EVENT",

                imei,

                event
            }
        );
    }

    // =========================================================
    // COMANDO
    // =========================================================
    //
    // Cada mudança de status de um comando (PENDENTE, ENVIADO,
    // RESPONDIDO, SEM_RESPOSTA, EXPIRADO, CANCELADO), com a resposta
    // do rastreador quando houver.

    function broadcastCommand(
        imei,
        comando
    ) {
        enviarParaInteressados(
            imei,
            {
                tipo:
                    "COMMAND",

                imei,

                comando
            }
        );
    }

    // =========================================================
    // TERMINAL
    // =========================================================

    function broadcastTerminal(
        mensagem
    ) {
        const texto =
            String(mensagem);

        const payload =
            JSON.stringify({
                tipo:
                    "TERMINAL",

                data:
                    texto,

                timestamp:
                    new Date().toISOString()
            });

        wss.clients.forEach(
            (client) => {
                if (
                    client.readyState !==
                    WebSocket.OPEN ||
                    sessaoEncerrada(client) ||
                    ehRestrito(client)
                ) {
                    return;
                }

                try {
                    client.send(
                        payload
                    );
                } catch (error) {
                    console.error(
                        "[WS] Erro ao enviar terminal:",
                        error.message
                    );
                }
            }
        );
    }

    // =========================================================
    // RETORNO
    // =========================================================

    return {
        broadcastLocation,
        broadcastStatus,
        broadcastOffline,
        broadcastAlarm,

        broadcastRouteStarted,
        broadcastRoutePoint,
        broadcastRouteFinished,

        broadcastStoppedLocation,
        broadcastMovement,
        broadcastEvent,
        broadcastCommand,

        broadcastTerminal
    };
}

module.exports =
    createWsServer;