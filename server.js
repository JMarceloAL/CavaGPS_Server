// server.js
// Ponto de entrada único: sobe o servidor TCP (recebe os rastreadores),
// a API HTTP (serve o app) e o WebSocket (tempo real) juntos.
//
// A API e o WebSocket compartilham a MESMA porta HTTP — o WebSocket vive
// no caminho /ws do mesmo servidor Express.

require("dotenv").config();

const http = require("http");

const createTcpServer = require("./tcp/tcpServer");
const createApiServer = require("./api/apiServer");
const createWsServer = require("./realtime/wsServer");
const trackerStore = require("./data/trackerStore");
const userStore = require("./auth/userStore");

const TCP_PORT = process.env.TCP_PORT || 5000;
const HTTP_PORT = process.env.HTTP_PORT || 3000;

// 💾 Carrega rotas, localizações paradas e última posição de cada
// rastreador do disco (store.json), ANTES de aceitar qualquer
// conexão TCP ou requisição HTTP. Também registra o "salvamento
// automático" que os outros módulos vão usar a partir de agora.
trackerStore.initialize();

// 🌐 API HTTP (Express) rodando dentro de um servidor HTTP "cru", para
// podermos anexar o WebSocket na mesma porta.
const app = createApiServer();
const httpServer = http.createServer(app);

// ⚡ WebSocket, anexado ao mesmo servidor HTTP (rota /ws)
const realtime = createWsServer(httpServer);

// 📡 TCP: recebe os rastreadores e agora também dispara os eventos
// em tempo real para os clientes WebSocket conectados.
createTcpServer(TCP_PORT, realtime);

// 👤 Usuários do monitor (sem nenhum, a tela de login pede para criar o
// administrador) antes de abrir a porta HTTP, para o login já nascer
// funcionando.
userStore
    .initialize()
    .then(() => {
        httpServer.listen(HTTP_PORT, () => {
            console.log(`API HTTP + WebSocket na porta ${HTTP_PORT} (ws em /ws)`);
        });
    })
    .catch((error) => {
        console.error("[auth] Falha ao iniciar os usuários:", error.message);
        process.exit(1);
    });