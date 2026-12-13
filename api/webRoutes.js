// api/webRoutes.js
//
// Rotas do painel web (public/app.html), a versão para navegador do
// aplicativo CAVA-Tracker-j16. Ficam no bloco "só rede interna" do
// apiServer:
//
//   /web/api/*   exigem o token de sessão do login (Authorization: Bearer)
//     GET    /config                   usuário, perfil e chave do mapa
//     GET    /rastreadores             lista do usuário logado
//     POST   /rastreadores             { nome, imei }
//     PUT    /rastreadores/:id         { nome, imei }
//     DELETE /rastreadores/:id
//     POST   /qr                       gera o QR "adicionar pelo celular"
//     GET    /qr/estado?t=<token>      o celular já cadastrou?
//
//   /web/qr/:token   SEM login: a página /adicionar (celular) usa o
//                    token do QR como autorização de um único cadastro
//     GET    /web/qr/:token            QR ainda vale?
//     POST   /web/qr/:token            { nome, imei }
//
// Mudar a própria lista (POST/PUT/DELETE e o QR) exige a permissão
// "rastreadores" no perfil "usuario" (tela Usuários, auth/userStore.js).
// Sem ela, quem monta a lista é o admin.

const os = require("os");
const express = require("express");

const sessionStore = require("../auth/sessionStore");
const qrTokenStore = require("../auth/qrTokenStore");
const userTrackerStore = require("../data/userTrackerStore");
const trackerStore = require("../data/trackerStore");
const userStore = require("../auth/userStore");
const { contextoDoPedido, semCache } = require("../auth/security");
const { tokenDoPedido } = require("../auth/authRoutes");

const router = express.Router();
const rotasQr = express.Router();

// ------------------------------------------------------------------
// SESSÃO
// ------------------------------------------------------------------

function exigirSessao(req, res, next) {
    semCache(res);

    const sessao = sessionStore.validarToken(
        tokenDoPedido(req),
        contextoDoPedido(req)
    );

    if (!sessao) {
        return res.status(401).json({ error: "Sessão expirada ou inválida" });
    }

    req.sessao = sessao;
    next();
}

router.use(exigirSessao);

// ------------------------------------------------------------------
// FORMATO DE RESPOSTA
// ------------------------------------------------------------------

/** Rastreador da lista + se o servidor já recebeu esse IMEI alguma vez. */
function paraResposta(rastreador) {
    return {
        id: rastreador.id,
        nome: rastreador.nome,
        imei: rastreador.imei,
        imeiExibicao: userTrackerStore.imeiParaExibir(rastreador.imei),
        conhecido: Boolean(trackerStore.getTracker(rastreador.imei)),
        criadoEm: rastreador.criadoEm,
    };
}

function responderResultado(res, resultado, status = 200) {
    if (resultado.error) {
        return res
            .status(resultado.notFound ? 404 : 400)
            .json({ error: resultado.error });
    }

    return res.status(status).json(paraResposta(resultado.value));
}

// ------------------------------------------------------------------
// CONFIGURAÇÃO DA PÁGINA
// ------------------------------------------------------------------

router.get("/config", (req, res) => {
    res.json({
        usuario: req.sessao.usuario,
        perfil: req.sessao.perfil,
        // Chave pública do MapTiler (a mesma do app). Ela aparece no
        // navegador de qualquer jeito, então restrinja-a por domínio no
        // painel do MapTiler.
        mapTilerKey: process.env.MAPTILER_KEY || "",
    });
});

// ------------------------------------------------------------------
// LISTA DE RASTREADORES DO USUÁRIO
// ------------------------------------------------------------------

router.get("/rastreadores", (req, res) => {
    res.json({
        rastreadores: userTrackerStore
            .listar(req.sessao.usuario)
            .map(paraResposta),
    });
});

/** Conta sem registro (testes) segue podendo, como antes. */
function podeMudarLista(usuario, perfil) {
    return perfil === "admin" || (userStore.permissoesDe(usuario) || userStore.PERMISSOES_COMPLETAS).rastreadores;
}

function exigirPermissaoDeLista(req, res, next) {
    if (!podeMudarLista(req.sessao.usuario, req.sessao.perfil)) {
        return res.status(403).json({ error: "Sem permissão para mudar a lista de rastreadores. Fale com o administrador." });
    }

    next();
}

router.post("/rastreadores", exigirPermissaoDeLista, (req, res) => {
    responderResultado(
        res,
        userTrackerStore.adicionar(req.sessao.usuario, req.body),
        201
    );
});

router.put("/rastreadores/:id", exigirPermissaoDeLista, (req, res) => {
    responderResultado(
        res,
        userTrackerStore.atualizar(req.sessao.usuario, req.params.id, req.body)
    );
});

router.delete("/rastreadores/:id", exigirPermissaoDeLista, (req, res) => {
    if (!userTrackerStore.remover(req.sessao.usuario, req.params.id)) {
        return res.status(404).json({ error: "Rastreador não encontrado." });
    }

    res.json({ removed: true });
});

// ------------------------------------------------------------------
// QR CODE: ENDEREÇO DA REDE LOCAL
// ------------------------------------------------------------------
//
// O QR precisa de um endereço que o CELULAR alcance. Se o painel foi
// aberto por localhost, esse endereço não serve: entram os IPs da rede
// local desta máquina. Wi-Fi/rede doméstica (192.168.x) vem primeiro;
// 172.16-31.x costuma ser adaptador virtual (Hyper-V, WSL, Docker).

function ehLoopbackHost(hostname) {
    return (
        hostname === "localhost" ||
        hostname === "::1" ||
        hostname === "[::1]" ||
        hostname.startsWith("127.")
    );
}

function prioridadeIp(ip) {
    if (ip.startsWith("192.168.")) return 0;
    if (ip.startsWith("10.")) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    return 3;
}

function ipsDaRedeLocal() {
    const ips = [];

    for (const lista of Object.values(os.networkInterfaces())) {
        for (const item of lista || []) {
            const ipv4 = item.family === "IPv4" || item.family === 4;

            if (ipv4 && !item.internal && prioridadeIp(item.address) < 3) {
                ips.push(item.address);
            }
        }
    }

    return ips.sort((a, b) => prioridadeIp(a) - prioridadeIp(b));
}

/** Endereços-base (http://ip:porta) em que o celular pode abrir o QR. */
function enderecosParaCelular(req) {
    const protocolo = req.protocol === "https" ? "https" : "http";
    const host = String(req.headers.host || "");

    let hostname = host;
    let porta = String(req.socket.localPort || "");

    const comPorta = host.match(/^(\[[^\]]+\]|[^:]+):(\d+)$/);

    if (comPorta) {
        hostname = comPorta[1];
        porta = comPorta[2];
    } else if (host) {
        // Host sem porta = porta padrão do protocolo (atrás de proxy).
        porta = "";
    }

    const sufixoPorta = porta ? `:${porta}` : "";
    const enderecos = [];

    if (host && !ehLoopbackHost(hostname)) {
        enderecos.push(`${protocolo}://${host}`);
    }

    for (const ip of ipsDaRedeLocal()) {
        enderecos.push(`${protocolo}://${ip}${sufixoPorta}`);
    }

    return [...new Set(enderecos)];
}

router.post("/qr", exigirPermissaoDeLista, (req, res) => {
    const { token, expiraEm } = qrTokenStore.criar(req.sessao.usuario);

    const enderecos = enderecosParaCelular(req).map(
        (base) => `${base}/adicionar?t=${encodeURIComponent(token)}`
    );

    res.status(201).json({ token, expiraEm, enderecos });
});

router.get("/qr/estado", (req, res) => {
    const registro = qrTokenStore.consultar(req.query.t);

    // Só quem gerou o QR acompanha o resultado dele.
    if (!registro || registro.usuario !== String(req.sessao.usuario).toLowerCase()) {
        return res.json({ valido: false, adicionado: null });
    }

    res.json({
        valido: true,
        expiraEm: new Date(registro.expiraEm).toISOString(),
        adicionado: registro.adicionado
            ? paraResposta(registro.adicionado)
            : null,
    });
});

// ------------------------------------------------------------------
// PÁGINA DO CELULAR (sem login, autorizada pelo token do QR)
// ------------------------------------------------------------------

rotasQr.use((req, res, next) => {
    semCache(res);
    next();
});

rotasQr.get("/:token", (req, res) => {
    const registro = qrTokenStore.consultar(req.params.token);

    if (!registro || registro.adicionado) {
        return res.status(410).json({
            error: registro
                ? "Este QR code já foi usado. Gere outro no painel."
                : "QR code vencido ou inválido. Gere outro no painel.",
        });
    }

    res.json({
        valido: true,
        expiraEm: new Date(registro.expiraEm).toISOString(),
        nomeMax: userTrackerStore.NOME_MAX,
    });
});

rotasQr.post("/:token", (req, res) => {
    // A permissão pode ter sido tirada depois de o QR ser gerado.
    const resultado = qrTokenStore.usar(req.params.token, (usuario) =>
        podeMudarLista(usuario, userStore.usuarioPublico(usuario)?.perfil)
            ? userTrackerStore.adicionar(usuario, req.body)
            : { error: "Sem permissão para mudar a lista de rastreadores." }
    );

    if (resultado.error) {
        return res
            .status(resultado.gone ? 410 : 400)
            .json({ error: resultado.error });
    }

    console.log(
        `[web] Rastreador cadastrado pelo QR (ip=${contextoDoPedido(req).ip})`
    );

    const rastreador = paraResposta(resultado.value);

    // O celular só precisa confirmar o que foi salvo.
    res.status(201).json({
        nome: rastreador.nome,
        imeiExibicao: rastreador.imeiExibicao,
        conhecido: rastreador.conhecido,
    });
});

module.exports = { router, rotasQr, enderecosParaCelular };
