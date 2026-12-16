// api/apiServer.js

const path = require("path");
const express = require("express");
const cors = require("cors");

const routes = require("./routes");
const pareamentoRoutes = require("./pareamentoRoutes");
const adminRoutes = require("./adminRoutes");
const { router: webRoutes, rotasQr } = require("./webRoutes");

const {
    cabecalhosDeSeguranca,
    porteiroDePaginas,
    semCache,
    lerCookies,
    contextoDoPedido,
    COOKIE_GATE,
    apenasRedeInterna,
    ehAcessoInternoPermitido,
    CSP_ADICIONAR,
} = require("../auth/security");

const sessionStore = require("../auth/sessionStore");

const { router: authRouter, servirLogin } = require("../auth/authRoutes");

/**
 * Variável de ambiente é sempre string, mas o Express espera boolean,
 * número ou endereço/keyword para "trust proxy". Sem essa conversão,
 * TRUST_PROXY=true (a forma mais natural de escrever) derruba o
 * servidor logo na inicialização.
 */
function analisarTrustProxy(valor) {
    if (valor === "true") return true;
    if (valor === "false") return false;
    if (/^\d+$/.test(valor)) return Number(valor);

    // Formas que o Express já entende como string: um IP, uma faixa
    // CIDR, uma lista separada por vírgula, ou palavras-chave como
    // "loopback", "linklocal", "uniquelocal".
    return valor;
}

function createApiServer() {

    const app = express();

    // Não anunciar o framework nem confiar em proxy por padrão.
    app.disable("x-powered-by");
    app.set("etag", false);

    // Se o servidor ficar atrás de Nginx/Cloudflare, ligue com
    // TRUST_PROXY=1 no .env — sem isso, req.ip seria sempre o do proxy
    // e o bloqueio por IP protegeria a pessoa errada.
    if (process.env.TRUST_PROXY) {
        app.set("trust proxy", analisarTrustProxy(process.env.TRUST_PROXY));
    }

    app.use(cabecalhosDeSeguranca);

    // ---------------------------------------------------------------
    // CORS
    // ---------------------------------------------------------------
    //
    // Antes estava liberado para qualquer site. O aplicativo nativo não
    // precisa de CORS, e o monitor roda na mesma origem — então o
    // padrão agora é NÃO liberar ninguém de fora. Se precisar de um
    // front em outro domínio, liste-o em CORS_ORIGINS separado por
    // vírgula.

    const origensPermitidas = (process.env.CORS_ORIGINS || "")
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean);

    if (origensPermitidas.length > 0) {
        app.use(
            cors({
                origin: origensPermitidas,
                credentials: false,
                methods: ["GET", "POST"],
                allowedHeaders: ["Content-Type", "x-api-key", "Authorization"],
            })
        );
    }

    // Corpo pequeno: a API só recebe JSON minúsculo (login). Limitar o
    // tamanho evita que alguém entupa a memória com um POST gigante.
    app.use(express.json({ limit: "10kb" }));

    // ---------------------------------------------------------------
    // RAIZ
    // ---------------------------------------------------------------
    //
    // Quem digita o endereço do servidor no navegador quer entrar no
    // monitor, não ver um JSON. Então:
    //
    //   navegador já logado  -> /app.html (painel web)
    //   navegador sem sessão -> /login.html
    //   aplicativo / curl    -> o healthcheck JSON de sempre
    //
    // A diferença é feita pelo header Accept: navegador pede
    // "text/html", cliente de API não pede.

    function ehNavegador(req) {
        const aceita = String(req.headers.accept || "");

        return aceita.includes("text/html");
    }

    const healthcheck = (req, res) => {
        semCache(res);

        res.json({
            api: "Cavalleta Connect",
            version: "1.0.0",
            status: "ONLINE"
        });
    };

    app.get("/", (req, res) => {
        semCache(res);

        if (!ehNavegador(req)) {
            return healthcheck(req, res);
        }

        // Um navegador de fora da rede interna pedindo HTML na raiz não
        // tem por que ver login nem monitor — mas o healthcheck em JSON
        // continua público, então não interrompe o aplicativo nem
        // ferramentas de monitoramento externo.
        if (!ehAcessoInternoPermitido(contextoDoPedido(req).ip)) {
            return healthcheck(req, res);
        }

        const cookies = lerCookies(req);

        const sessao = sessionStore.validarGate(
            cookies[COOKIE_GATE],
            contextoDoPedido(req)
        );

        return res.redirect(302, sessao ? "/app.html" : "/login.html");
    });

    // Healthcheck explícito, para monitoramento externo que mande
    // Accept: text/html por engano.
    app.get("/health", healthcheck);

    // ---------------------------------------------------------------
    // AUTENTICAÇÃO E MONITOR — SÓ REDE INTERNA
    // ---------------------------------------------------------------
    //
    // Tudo relacionado ao monitor (login, /auth, as páginas HTML e os
    // arquivos estáticos em public/) exige que a requisição venha de
    // loopback ou de uma rede privada. Um IP público leva 403 direto,
    // sem sequer chegar perto do cookie ou do arquivo no disco.
    //
    // A única exceção é justamente /api: ela é montada depois, então
    // nem passa por este bloco, e continua acessível de qualquer
    // lugar da internet, para o aplicativo.

    app.use((req, res, next) => {
        if (req.path.startsWith("/api")) {
            return next();
        }

        return apenasRedeInterna(req, res, next);
    });

    // A página de login é servida por uma rota própria porque cada
    // carregamento recebe um nonce novo no Content-Security-Policy.
    app.get(["/login", "/login.html"], servirLogin);

    app.use("/auth", authRouter);

    // Painel web (app.html): lista de rastreadores do usuário e QR code.
    app.use("/web/api", webRoutes);

    // Celular que leu o QR: página e cadastro SEM login, autorizados só
    // pelo token do QR (ver auth/qrTokenStore.js). Continua valendo a
    // regra "só rede interna" deste bloco.
    app.use("/web/qr", rotasQr);

    app.get("/adicionar", (req, res) => {
        semCache(res);
        res.setHeader("Content-Security-Policy", CSP_ADICIONAR);
        res.sendFile(path.join(__dirname, "..", "public", "adicionar.html"));
    });

    // O monitor e a administração agora são a tela Servidor do painel
    // (só admin; os dados vêm de /admin/api, protegida por exigirAdmin).
    // Os endereços antigos continuam funcionando.
    app.get(["/admin", "/admin.html", "/monitor", "/monitor.html"], (req, res) =>
        res.redirect(302, "/app.html#/servidor")
    );

    // O porteiro roda ANTES do express.static: sem sessão válida, o
    // app.html nem chega a ser lido do disco. Digitar /app.html na
    // barra leva direto para a tela de login.
    app.use(porteiroDePaginas);

    app.use(
        express.static(path.join(__dirname, "..", "public"), {
            index: false,
            dotfiles: "deny",
            redirect: false,
        })
    );

    // Atalho amigável.
    app.get("/app", (req, res) => res.redirect(302, "/app.html"));

    // API da administração (comandos, pacotes, log bruto). Continua
    // dentro do bloco "só rede interna"; cada rota exige perfil admin.
    app.use("/admin/api", adminRoutes);

    // ---------------------------------------------------------------
    // A PARTIR DAQUI, LIVRE PARA A INTERNET
    // ---------------------------------------------------------------

    // ---------------------------------------------------------------
    // DADOS
    // ---------------------------------------------------------------

    // O aplicativo que leu o QR "Conectar app" troca o token pela chave
    // da API (sem x-api-key; ver api/pareamentoRoutes.js). Antes de
    // routes, que exige a chave em tudo.
    app.use("/api/app", pareamentoRoutes);

    app.use("/api", routes);

    // ---------------------------------------------------------------
    // 404 / ERROS
    // ---------------------------------------------------------------

    app.use((req, res) => {
        semCache(res);
        res.status(404).json({ error: "Rota não encontrada" });
    });

    // Handler de erro: nunca devolve stack trace para o cliente.
    app.use((error, req, res, next) => {
        console.error("[api] Erro não tratado:", error.message);

        if (res.headersSent) {
            return next(error);
        }

        semCache(res);
        res.status(500).json({ error: "Erro interno" });
    });

    return app;

}

module.exports = createApiServer;