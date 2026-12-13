// auth/qrTokenStore.js
//
// Tokens do QR code "adicionar rastreador pelo celular". O painel web
// (logado) gera um QR com o endereço /adicionar?t=<token>; o celular,
// na mesma rede, abre essa página SEM fazer login e cadastra um
// rastreador (nome + IMEI) na lista de quem gerou o QR.
//
// Por isso o token vale pouco e só para isso:
//   - expira em 10 minutos;
//   - serve para UM cadastro (depois só informa o que foi cadastrado);
//   - cada usuário tem um QR ativo por vez (gerar outro anula o anterior);
//   - fica só na memória: reiniciar o servidor anula todos.

const crypto = require("crypto");

const VALIDADE_MS = 10 * 60 * 1000;

/** hash do token -> { usuario, criadoEm, expiraEm, adicionado } */
const tokens = new Map();

// Guarda só o hash: um dump da memória não entrega tokens utilizáveis
// (mesmo cuidado do sessionStore).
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

/** Novo QR para o usuário (anula o anterior dele). */
function criar(usuario) {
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
        criadoEm: agora,
        expiraEm: agora + VALIDADE_MS,
        adicionado: null,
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

/**
 * Usa o token para um cadastro. `cadastrar(usuario)` faz o cadastro de
 * fato e devolve { value } ou { error }; o token só é gasto se der certo
 * (um IMEI digitado errado no celular pode ser corrigido e reenviado).
 */
function usar(token, cadastrar) {
    const registro = consultar(token);

    if (!registro) {
        return { error: "QR code vencido ou inválido. Gere outro no painel.", gone: true };
    }

    if (registro.adicionado) {
        return { error: "Este QR code já foi usado. Gere outro no painel.", gone: true };
    }

    const resultado = cadastrar(registro.usuario);

    if (resultado.value) {
        registro.adicionado = resultado.value;
    }

    return resultado;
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
