// auth/sessionStore.js
//
// Guarda as sessões autenticadas em memória (nunca em disco, nunca no
// store.json). Cada sessão tem DOIS segredos distintos:
//
//   1. sessionToken -> fica no sessionStorage do navegador e é enviado
//      no header "Authorization: Bearer ..." e no WebSocket. É ele que
//      dá acesso aos DADOS.
//
//   2. gateToken -> vai num cookie httpOnly + SameSite=Strict, que o
//      JavaScript da página NÃO consegue ler. Serve só para o servidor
//      decidir se entrega o arquivo monitor.html. É ele que impede
//      alguém de simplesmente digitar /monitor.html na barra.
//
// Essa separação é proposital: o cookie sozinho não serve para chamar a
// API (por isso não existe risco de CSRF), e o token sozinho não abre a
// página. Como o sessionToken vive no sessionStorage, fechar a aba já
// derruba o acesso; como o cookie é de sessão (sem Max-Age), fechar o
// navegador derruba também.

const crypto = require("crypto");

// ------------------------------------------------------------------
// CONFIGURAÇÃO (ajustável pelo .env)
// ------------------------------------------------------------------

const MAX_HORAS = numeroEnv("SESSION_MAX_HOURS", 8, 1, 72);
const IDLE_MINUTOS = numeroEnv("SESSION_IDLE_MINUTES", 30, 1, 1440);

// Amarrar a sessão ao IP dificulta muito o roubo de token, mas pode
// incomodar em rede móvel (o IP muda). Desligue com SESSION_BIND_IP=false.
const AMARRAR_IP = process.env.SESSION_BIND_IP !== "false";

const TTL_ABSOLUTO_MS = MAX_HORAS * 60 * 60 * 1000;
const TTL_INATIVIDADE_MS = IDLE_MINUTOS * 60 * 1000;

// Teto de sessões simultâneas: evita que alguém consiga inflar a
// memória do processo abrindo logins em sequência.
const MAX_SESSOES = 50;

function numeroEnv(nome, padrao, minimo, maximo) {
    const bruto = Number(process.env[nome]);

    if (!Number.isFinite(bruto)) {
        return padrao;
    }

    return Math.min(Math.max(bruto, minimo), maximo);
}

// ------------------------------------------------------------------
// ESTADO
// ------------------------------------------------------------------

/** token -> sessão */
const sessoes = new Map();

/** gateToken -> token */
const indicePorGate = new Map();

// ------------------------------------------------------------------
// HELPERS
// ------------------------------------------------------------------

function gerarSegredo() {
    return crypto.randomBytes(32).toString("hex");
}

function impressaoDigital(userAgent) {
    return crypto
        .createHash("sha256")
        .update(String(userAgent || ""))
        .digest("hex");
}

function expirada(sessao, agora) {
    if (agora - sessao.criadaEm > TTL_ABSOLUTO_MS) {
        return true;
    }

    if (agora - sessao.ultimoUso > TTL_INATIVIDADE_MS) {
        return true;
    }

    return false;
}

function remover(sessao) {
    if (!sessao) {
        return;
    }

    sessoes.delete(sessao.token);
    indicePorGate.delete(sessao.gateToken);
}

// ------------------------------------------------------------------
// API PÚBLICA
// ------------------------------------------------------------------

/**
 * Cria uma sessão nova e devolve os dois segredos.
 */
function criar({ usuario, perfil, ip, userAgent }) {
    limpar();

    // Se estourou o teto, derruba a sessão mais antiga em vez de
    // recusar o login legítimo do administrador.
    while (sessoes.size >= MAX_SESSOES) {
        let maisAntiga = null;

        for (const sessao of sessoes.values()) {
            if (!maisAntiga || sessao.criadaEm < maisAntiga.criadaEm) {
                maisAntiga = sessao;
            }
        }

        remover(maisAntiga);
    }

    const agora = Date.now();

    const sessao = {
        token: gerarSegredo(),
        gateToken: gerarSegredo(),
        usuario,
        perfil: perfil || "usuario",
        ip: ip || null,
        uaHash: impressaoDigital(userAgent),
        criadaEm: agora,
        ultimoUso: agora,
    };

    sessoes.set(sessao.token, sessao);
    indicePorGate.set(sessao.gateToken, sessao.token);

    return sessao;
}

/**
 * Valida um sessionToken. Devolve a sessão (renovando o tempo de
 * inatividade) ou null. A comparação do token usa a própria Map, que é
 * O(1) e não vaza o segredo — o token tem 256 bits de entropia, então
 * não há espaço para adivinhação por força bruta.
 */
function validarToken(token, contexto = {}) {
    if (typeof token !== "string" || token.length !== 64) {
        return null;
    }

    const sessao = sessoes.get(token);

    if (!sessao) {
        return null;
    }

    return conferirERenovar(sessao, contexto);
}

/**
 * Valida o cookie de portaria (gateToken).
 */
function validarGate(gateToken, contexto = {}) {
    if (typeof gateToken !== "string" || gateToken.length !== 64) {
        return null;
    }

    const token = indicePorGate.get(gateToken);

    if (!token) {
        return null;
    }

    return conferirERenovar(sessoes.get(token), contexto);
}

function conferirERenovar(sessao, contexto) {
    if (!sessao) {
        return null;
    }

    const agora = Date.now();

    if (expirada(sessao, agora)) {
        remover(sessao);
        return null;
    }

    // Token roubado e usado de outra máquina/navegador não passa.
    if (contexto.userAgent !== undefined) {
        if (impressaoDigital(contexto.userAgent) !== sessao.uaHash) {
            remover(sessao);
            return null;
        }
    }

    if (AMARRAR_IP && contexto.ip !== undefined && sessao.ip) {
        if (contexto.ip !== sessao.ip) {
            remover(sessao);
            return null;
        }
    }

    sessao.ultimoUso = agora;

    return sessao;
}

function destruirPorToken(token) {
    const sessao = sessoes.get(token);
    remover(sessao);
    return Boolean(sessao);
}

function destruirPorGate(gateToken) {
    const token = indicePorGate.get(gateToken);

    if (!token) {
        return false;
    }

    return destruirPorToken(token);
}

/**
 * Remove sessões vencidas. Roda no login e num timer leve.
 */
function limpar() {
    const agora = Date.now();

    for (const sessao of [...sessoes.values()]) {
        if (expirada(sessao, agora)) {
            remover(sessao);
        }
    }
}

const timer = setInterval(limpar, 60 * 1000);

// Não segura o processo vivo só por causa da limpeza.
if (typeof timer.unref === "function") {
    timer.unref();
}

module.exports = {
    criar,
    validarToken,
    validarGate,
    destruirPorToken,
    destruirPorGate,
    limpar,
    TTL_ABSOLUTO_MS,
    TTL_INATIVIDADE_MS,
};
