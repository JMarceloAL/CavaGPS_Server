// auth/security.js
//
// Peças de segurança compartilhadas: cabeçalhos HTTP, leitura de cookie
// (sem dependência nova) e o "porteiro" que impede alguém de abrir
// /app.html digitando o endereço na barra do navegador.

const sessionStore = require("./sessionStore");

const COOKIE_GATE = "cc_gate";

// ------------------------------------------------------------------
// COOKIES
// ------------------------------------------------------------------

/**
 * Parser de cookie minúsculo. Só precisamos ler um cookie nosso, então
 * não vale a pena trazer o pacote cookie-parser para o projeto.
 */
function lerCookies(req) {
    const cabecalho = req.headers.cookie;

    if (!cabecalho || typeof cabecalho !== "string") {
        return {};
    }

    // Limite defensivo: cookie gigante é sintoma de abuso.
    if (cabecalho.length > 4096) {
        return {};
    }

    const saida = {};

    for (const parte of cabecalho.split(";")) {
        const igual = parte.indexOf("=");

        if (igual < 1) {
            continue;
        }

        const nome = parte.slice(0, igual).trim();
        const valor = parte.slice(igual + 1).trim();

        if (!nome) {
            continue;
        }

        try {
            saida[nome] = decodeURIComponent(valor);
        } catch {
            saida[nome] = valor;
        }
    }

    return saida;
}

function ehHttps(req) {
    return (
        req.secure ||
        String(req.headers["x-forwarded-proto"] || "")
            .split(",")[0]
            .trim() === "https"
    );
}

function definirCookieGate(req, res, gateToken) {
    const partes = [
        `${COOKIE_GATE}=${gateToken}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Strict",
    ];

    // Sem Max-Age/Expires de propósito: é um cookie de sessão do
    // navegador. Fechou o navegador, o cookie morre junto.
    if (ehHttps(req)) {
        partes.push("Secure");
    }

    res.setHeader("Set-Cookie", partes.join("; "));
}

function limparCookieGate(req, res) {
    const partes = [
        `${COOKIE_GATE}=`,
        "Path=/",
        "HttpOnly",
        "SameSite=Strict",
        "Max-Age=0",
    ];

    if (ehHttps(req)) {
        partes.push("Secure");
    }

    res.setHeader("Set-Cookie", partes.join("; "));
}

// ------------------------------------------------------------------
// IDENTIFICAÇÃO DO CLIENTE
// ------------------------------------------------------------------

const TRUST_PROXY_LIGADO = Boolean(process.env.TRUST_PROXY);

/**
 * Descobre o IP de quem fez a requisição de um jeito que dá o MESMO
 * resultado tanto para rotas Express (login, /api) quanto para o
 * handshake cru do WebSocket (que não passa pelo Express e por isso
 * nunca enxerga a configuração "trust proxy").
 *
 * Sem essa consistência, uma sessão criada pelo login (IP calculado
 * pelo Express) seria invalidada na hora de abrir o WebSocket (IP
 * calculado direto do socket), sempre que houver um proxy no meio —
 * e a checagem de rede interna ficaria furada do mesmo jeito.
 */
function resolverIp(req) {
    // req.ip só existe em requisições que passaram pelo Express. Ali,
    // ele já respeita "trust proxy" sozinho.
    if (req.ip) {
        return normalizarIp(req.ip);
    }

    const remoto = normalizarIp(
        (req.socket && req.socket.remoteAddress) || "desconhecido"
    );

    // Caminho cru (upgrade do WebSocket): só olhamos X-Forwarded-For
    // na mão se o operador declarou explicitamente que confia num
    // proxy à frente (TRUST_PROXY no .env) E a conexão veio desse
    // proxy — um proxy reverso na própria máquina (loopback). Conexão
    // direta na porta HTTP (vinda da internet ou da rede) manda o
    // cabeçalho que quiser: aceitá-lo deixaria qualquer um se passar
    // por um IP da rede interna.
    //
    // Vale o ÚLTIMO endereço da lista: é o que o proxy acrescentou;
    // os anteriores vieram do próprio cliente.
    if (TRUST_PROXY_LIGADO && ehLoopback(remoto)) {
        const cabecalho =
            req.headers && req.headers["x-forwarded-for"];

        if (typeof cabecalho === "string" && cabecalho.trim()) {
            const enderecos = cabecalho.split(",");

            return normalizarIp(enderecos[enderecos.length - 1].trim());
        }
    }

    return remoto;
}

function contextoDoPedido(req) {
    return {
        ip: resolverIp(req) || "desconhecido",
        userAgent: (req.headers && req.headers["user-agent"]) || "",
    };
}

// ------------------------------------------------------------------
// REDE INTERNA
// ------------------------------------------------------------------
//
// O monitor não deve ser alcançável pela internet — só a API é
// pública. Como o monitor roda no mesmo processo/porta que a API,
// quem separa os dois é o IP de origem da requisição: endereços de
// loopback (a própria máquina) e de rede privada (192.168.x.x,
// 10.x.x.x, etc.) passam; qualquer IP público é recusado.

function normalizarIp(ip) {
    const texto = String(ip || "");

    // Requisições IPv4 que chegam por um socket IPv6 vêm prefixadas
    // com "::ffff:" (ex.: "::ffff:192.168.0.10").
    return texto.startsWith("::ffff:") ? texto.slice(7) : texto;
}

function ehLoopback(ip) {
    const limpo = normalizarIp(ip);

    return (
        limpo === "127.0.0.1" ||
        limpo === "::1" ||
        limpo === "localhost"
    );
}

function ehRedePrivada(ip) {
    const limpo = normalizarIp(ip);

    if (ehLoopback(limpo)) {
        return true;
    }

    const ipv4 = limpo.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);

    if (ipv4) {
        const a = Number(ipv4[1]);
        const b = Number(ipv4[2]);

        if (a === 10) return true; // 10.0.0.0/8
        if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
        if (a === 192 && b === 168) return true; // 192.168.0.0/16
        if (a === 169 && b === 254) return true; // link-local

        return false;
    }

    // IPv6: ULA (fc00::/7) e link-local (fe80::/10) — cobre as duas
    // faixas checando os primeiros caracteres em minúsculo.
    const v6 = limpo.toLowerCase();

    if (v6.startsWith("fc") || v6.startsWith("fd")) return true;

    if (
        v6.startsWith("fe8") ||
        v6.startsWith("fe9") ||
        v6.startsWith("fea") ||
        v6.startsWith("feb")
    ) {
        return true;
    }

    return false;
}

// MONITOR_SOMENTE_LOOPBACK=true restringe ainda mais: só a própria
// máquina do servidor (nem o resto da rede local) vê o monitor.
const SOMENTE_LOOPBACK =
    process.env.MONITOR_SOMENTE_LOOPBACK === "true";

function ehAcessoInternoPermitido(ip) {
    return SOMENTE_LOOPBACK ? ehLoopback(ip) : ehRedePrivada(ip);
}

/**
 * Bloqueia qualquer IP que não seja da rede interna. Aplicado só nas
 * rotas do monitor (login, páginas HTML, /auth) — a API continua
 * pública para o aplicativo, de qualquer lugar da internet.
 *
 * A resposta é IDÊNTICA ao 404 genérico do resto do servidor — de
 * propósito. Um "403: só rede interna" confirma para quem está de
 * fora que existe algo ali, só esperando a rede certa. Um "404" comum
 * não distingue "bloqueado" de "isso nunca existiu", então não dá
 * pista nenhuma de que há um monitor por trás.
 */
function apenasRedeInterna(req, res, next) {
    const ip = contextoDoPedido(req).ip;

    if (ehAcessoInternoPermitido(ip)) {
        return next();
    }

    // Only server-side: fica no log do administrador, nunca na
    // resposta.
    console.warn(
        `[monitor] Acesso bloqueado: fora da rede interna (ip=${ip})`
    );

    semCache(res);

    res.status(404).json({ error: "Rota não encontrada" });
}

// ------------------------------------------------------------------
// CABEÇALHOS DE SEGURANÇA
// ------------------------------------------------------------------

/**
 * Cabeçalhos aplicados a todas as respostas. Não usamos helmet para
 * manter o projeto sem dependências novas — são poucos cabeçalhos e
 * fica explícito o que cada um faz.
 */
function cabecalhosDeSeguranca(req, res, next) {
    // Não deixa a página ser embutida em iframe (anti-clickjacking).
    res.setHeader("X-Frame-Options", "DENY");

    // Impede o navegador de "adivinhar" o tipo do conteúdo.
    res.setHeader("X-Content-Type-Options", "nosniff");

    // Não vaza a URL (nem a chave, se um dia aparecer em query) para
    // sites externos.
    res.setHeader("Referrer-Policy", "no-referrer");

    // Desliga APIs que esta aplicação não usa.
    res.setHeader(
        "Permissions-Policy",
        "geolocation=(), camera=(), microphone=(), payment=(), usb=()"
    );

    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");

    // Some com o "Express" na resposta.
    res.removeHeader("X-Powered-By");

    if (ehHttps(req)) {
        res.setHeader(
            "Strict-Transport-Security",
            "max-age=31536000; includeSubDomains"
        );
    }

    next();
}

/**
 * CSP da tela de login: tudo bloqueado, só roda o script com o nonce
 * que o servidor gerou naquele instante. Se alguém conseguir injetar
 * HTML na página, o script injetado não executa.
 */
function cspLogin(nonce) {
    return [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "img-src 'self' data:",
        "connect-src 'self'",
        "form-action 'none'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
    ].join("; ");
}

/**
 * CSP das páginas com login (app.html). Os scripts são todos arquivos da
 * própria origem (public/assets/, gerados pelo build do React em web/, e
 * public/painel-guarda.js), sem 'unsafe-inline'.
 * Fora da origem, só o mapa: MapTiler (estilo, tiles, fontes e ícones,
 * com MAPTILER_KEY no .env) ou, sem a chave, os tiles do
 * OpenStreetMap. O MapLibre roda o desenho do mapa num worker.
 * style-src aceita inline porque o MapLibre posiciona marcadores e
 * popups com style="".
 */
const CSP_APP = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://api.maptiler.com https://tile.openstreetmap.org",
    "font-src 'self'",
    "connect-src 'self' ws: wss: https://api.maptiler.com https://tile.openstreetmap.org",
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
].join("; ");

/**
 * CSP da página /adicionar (celular que leu o QR): nada além da
 * própria origem.
 */
const CSP_ADICIONAR = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
].join("; ");

function semCache(res) {
    res.setHeader(
        "Cache-Control",
        "no-store, no-cache, must-revalidate, private"
    );

    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
}

// ------------------------------------------------------------------
// PORTEIRO DAS PÁGINAS
// ------------------------------------------------------------------

/**
 * Intercepta qualquer requisição a um arquivo .html (exceto o login)
 * ANTES do express.static. Sem cookie de sessão válido, o arquivo nem
 * chega a ser lido do disco — o visitante é mandado para /login.html.
 */
function porteiroDePaginas(req, res, next) {
    const caminho = req.path.toLowerCase();

    const ehPagina =
        caminho.endsWith(".html") || caminho === "/monitor";

    if (!ehPagina) {
        return next();
    }

    if (caminho === "/login.html") {
        return next();
    }

    const cookies = lerCookies(req);
    const contexto = contextoDoPedido(req);

    const sessao = sessionStore.validarGate(
        cookies[COOKIE_GATE],
        contexto
    );

    if (!sessao) {
        semCache(res);
        return res.redirect(302, "/login.html");
    }

    semCache(res);
    res.setHeader("Content-Security-Policy", CSP_APP);

    next();
}

// ------------------------------------------------------------------
// PERFIL DE ADMINISTRADOR
// ------------------------------------------------------------------

/**
 * Libera a rota só para sessões com perfil "admin". Usar nas rotas da
 * parte de administração, depois de o token já ter sido validado:
 *
 *   router.post("/admin/...", exigirAdmin, handler)
 *
 * O token vem do header "Authorization: Bearer ...".
 */
function exigirAdmin(req, res, next) {
    const cabecalho = req.headers.authorization || "";

    const token = cabecalho.startsWith("Bearer ")
        ? cabecalho.slice(7).trim()
        : null;

    const sessao = sessionStore.validarToken(token, contextoDoPedido(req));

    if (!sessao) {
        semCache(res);
        return res.status(401).json({ erro: "Sessão inválida." });
    }

    if (sessao.perfil !== "admin") {
        semCache(res);
        return res.status(403).json({ erro: "Acesso restrito ao administrador." });
    }

    req.sessao = sessao;

    next();
}

module.exports = {
    COOKIE_GATE,
    exigirAdmin,
    lerCookies,
    definirCookieGate,
    limparCookieGate,
    contextoDoPedido,
    resolverIp,
    cabecalhosDeSeguranca,
    cspLogin,
    CSP_APP,
    CSP_ADICIONAR,
    semCache,
    porteiroDePaginas,
    ehHttps,
    ehAcessoInternoPermitido,
    apenasRedeInterna,
};