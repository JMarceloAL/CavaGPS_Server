// auth/commandSessionStore.js
//
// Sessões curtas para os comandos de parâmetros e controle que o
// aplicativo manda pela internet (rotas /api/.../comandos).
//
// O app já fala com a API usando a x-api-key, mas a chave sozinha não
// basta para mudar a configuração do rastreador ou bloquear o veículo:
// a pessoa entra com o usuário e a senha do servidor (os mesmos do
// monitor) e recebe um token que vale poucos minutos, mandado no
// header "x-comando-token".
//
// Diferente da sessão do monitor (auth/sessionStore.js), esta NÃO é
// amarrada ao IP: no 4G o IP do celular muda o tempo todo. Em troca,
// vale pouco tempo e some quando o servidor reinicia.
//
// Variável de ambiente:
//   COMANDO_SESSAO_MINUTOS=15   validade do token (1 a 120)

const crypto = require("crypto");

function numeroEnv(nome, padrao, minimo, maximo) {
    const valor = parseInt(process.env[nome], 10);

    if (!Number.isFinite(valor)) {
        return padrao;
    }

    return Math.min(maximo, Math.max(minimo, valor));
}

const TTL_MS = numeroEnv("COMANDO_SESSAO_MINUTOS", 15, 1, 120) * 60 * 1000;

const MAX_SESSOES = 100;

/** token -> { token, usuario, perfil, criadaEm, expiraEm } */
const sessoes = new Map();

function limpar() {
    const agora = Date.now();

    for (const [token, sessao] of sessoes) {
        if (sessao.expiraEm <= agora) {
            sessoes.delete(token);
        }
    }
}

function criar({ usuario, perfil }) {
    limpar();

    // Teto: derruba a mais antiga em vez de recusar quem acabou de
    // acertar a senha.
    while (sessoes.size >= MAX_SESSOES) {
        sessoes.delete(sessoes.keys().next().value);
    }

    const agora = Date.now();

    const sessao = {
        token: crypto.randomBytes(32).toString("hex"),
        usuario,
        perfil: perfil || "usuario",
        criadaEm: agora,
        expiraEm: agora + TTL_MS,
    };

    sessoes.set(sessao.token, sessao);

    return sessao;
}

/** Devolve a sessão ou null. O token tem 256 bits: a busca na Map basta. */
function validar(token) {
    if (typeof token !== "string" || token.length !== 64) {
        return null;
    }

    const sessao = sessoes.get(token);

    if (!sessao) {
        return null;
    }

    if (sessao.expiraEm <= Date.now()) {
        sessoes.delete(token);
        return null;
    }

    return sessao;
}

function destruir(token) {
    return sessoes.delete(token);
}

/** Depois de trocar a senha, os tokens tirados com a senha antiga caem. */
function destruirPorUsuario(usuario) {
    const alvo = String(usuario || "").toLowerCase();
    let total = 0;

    for (const [token, sessao] of sessoes) {
        if (String(sessao.usuario || "").toLowerCase() === alvo) {
            sessoes.delete(token);
            total += 1;
        }
    }

    return total;
}

const timer = setInterval(limpar, 60 * 1000);

if (typeof timer.unref === "function") {
    timer.unref();
}

module.exports = {
    criar,
    validar,
    destruir,
    destruirPorUsuario,
    TTL_MS,
};
