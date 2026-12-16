// auth/pareamentoStore.js
//
// Tokens do QR "Conectar app" (tela Servidor > Conectar app, só admin).
// O QR leva a URL da API e um token; o aplicativo lê o QR e troca o
// token pela chave da API e pela lista de rastreadores escolhida
// (POST /api/app/pareamento, ver api/pareamentoRoutes.js).
//
// A chave da API NÃO vai no QR: uma foto da tela não entrega acesso
// nenhum depois que o token foi usado ou venceu. Por isso o token:
//   - expira em 10 minutos;
//   - serve para UM aplicativo (depois só informa quando foi usado);
//   - cada admin tem um QR ativo por vez (gerar outro anula o anterior);
//   - fica só na memória: reiniciar o servidor anula todos.

const crypto = require("crypto");

const VALIDADE_MS = 10 * 60 * 1000;

/** hash do token -> { usuario, url, rastreadores, criadoEm, expiraEm, usadoEm } */
const tokens = new Map();

// Guarda só o hash: um dump da memória não entrega tokens utilizáveis
// (mesmo cuidado do sessionStore e do qrTokenStore).
function hash(token) {
    return crypto
        .createHash("sha256")
        .update(String(token))
        .digest("hex");
}

function limparVencidos(agora = Date.now()) {
    for (const [chave, registro] of tokens) {
        if (registro.expiraEm <= agora) {
            tokens.delete(chave);
        }
    }
}

/**
 * Novo QR do admin (anula o anterior dele). `rastreadores` são os ids da
 * lista do admin (data/userTrackerStore.js) que vão para o app.
 */
function criar(usuario, { url, rastreadores }) {
    limparVencidos();

    const dono = String(usuario).toLowerCase();

    for (const [chave, registro] of tokens) {
        if (registro.usuario === dono) {
            tokens.delete(chave);
        }
    }

    const token = crypto.randomBytes(32).toString("base64url");
    const agora = Date.now();

    tokens.set(hash(token), {
        usuario: dono,
        url,
        rastreadores: [...rastreadores],
        criadoEm: agora,
        expiraEm: agora + VALIDADE_MS,
        usadoEm: null,
    });

    return { token, expiraEm: new Date(agora + VALIDADE_MS).toISOString() };
}

/** Registro do token, ou null se não existe / venceu. */
function consultar(token) {
    if (typeof token !== "string" || token.length < 20 || token.length > 100) {
        return null;
    }

    limparVencidos();

    return tokens.get(hash(token)) || null;
}

/** Gasta o token. Devolve { value: registro } ou { error }. */
function usar(token) {
    const registro = consultar(token);

    if (!registro) {
        return { error: "QR code vencido ou inválido. Gere outro no painel do servidor." };
    }

    if (registro.usadoEm) {
        return { error: "Este QR code já foi usado. Gere outro no painel do servidor." };
    }

    registro.usadoEm = Date.now();

    return { value: registro };
}

/** Só para os testes. */
function _limpar() {
    tokens.clear();
}

module.exports = {
    criar,
    consultar,
    usar,
    VALIDADE_MS,
    _limpar,
};
