// data/userTrackerStore.js
//
// Rastreadores cadastrados por cada usuário do painel web (nome + IMEI),
// o equivalente da lista que o aplicativo guarda no próprio celular.
// Ficam em data/user-trackers.json (fora do Git), separados por usuário:
//
//   { "versao": 1, "usuarios": { "marcelo": [ { id, nome, imei, ... } ] } }
//
// O IMEI é guardado no formato do servidor (16 dígitos, com o zero à
// esquerda que o rastreador manda no login), para bater direto com o
// trackerStore. Para exibir, use imeiParaExibir() (15 dígitos).
//
// O usuário de perfil "usuario" só enxerga na API e no WebSocket os
// IMEIs da própria lista (ver api/routes.js e realtime/wsServer.js).

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// USER_TRACKERS_FILE só existe para os testes não tocarem no arquivo real.
const ARQUIVO =
    process.env.USER_TRACKERS_FILE ||
    path.join(__dirname, "user-trackers.json");

const ARQUIVO_TMP = ARQUIVO + ".tmp";

const NOME_MAX = 25;
const MAX_POR_USUARIO = 50;

/** usuario (minúsculo) -> [{ id, nome, imei, criadoEm, atualizadoEm }] */
let porUsuario = null;

// ------------------------------------------------------------------
// DISCO
// ------------------------------------------------------------------

function carregar() {
    if (porUsuario) {
        return;
    }

    porUsuario = new Map();

    let dados;

    try {
        dados = JSON.parse(fs.readFileSync(ARQUIVO, "utf8"));
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.error(
                "[rastreadores-web] Não consegui ler user-trackers.json:",
                error.message
            );
        }

        return;
    }

    const usuarios =
        dados && typeof dados.usuarios === "object" ? dados.usuarios : {};

    for (const [usuario, lista] of Object.entries(usuarios)) {
        if (Array.isArray(lista)) {
            porUsuario.set(usuario.toLowerCase(), lista);
        }
    }
}

// Escrita atômica (arquivo temporário + rename): uma queda no meio da
// gravação nunca deixa o arquivo pela metade.
function salvar() {
    const usuarios = {};

    for (const [usuario, lista] of porUsuario) {
        if (lista.length > 0) {
            usuarios[usuario] = lista;
        }
    }

    fs.writeFileSync(
        ARQUIVO_TMP,
        JSON.stringify({ versao: 1, usuarios }, null, 2),
        "utf8"
    );
    fs.renameSync(ARQUIVO_TMP, ARQUIVO);
}

// ------------------------------------------------------------------
// VALIDAÇÃO
// ------------------------------------------------------------------

/**
 * "867689065681597" ou "0867689065681597" -> "0867689065681597".
 * Devolve null se não for um IMEI (15 dígitos, ou 16 começando com 0).
 */
function normalizarImei(valor) {
    const digitos = String(valor ?? "").replace(/\D/g, "");

    if (digitos.length === 15) {
        return "0" + digitos;
    }

    if (digitos.length === 16 && digitos.startsWith("0")) {
        return digitos;
    }

    return null;
}

/** "0867689065681597" -> "867689065681597" (como vem na etiqueta). */
function imeiParaExibir(imei) {
    const texto = String(imei ?? "");

    return texto.length === 16 && texto.startsWith("0")
        ? texto.slice(1)
        : texto;
}

function validar(dados) {
    const nome =
        typeof dados?.nome === "string" ? dados.nome.trim() : "";

    if (!nome) {
        return { error: "Preencha o nome do rastreador." };
    }

    if (nome.length > NOME_MAX) {
        return { error: `O nome pode ter no máximo ${NOME_MAX} caracteres.` };
    }

    const imei = normalizarImei(dados?.imei);

    if (!imei) {
        return { error: "IMEI inválido. O IMEI deve ter 15 dígitos." };
    }

    return { value: { nome, imei } };
}

function chave(usuario) {
    return String(usuario ?? "").toLowerCase();
}

function listaDe(usuario) {
    carregar();

    return porUsuario.get(chave(usuario)) || [];
}

// ------------------------------------------------------------------
// OPERAÇÕES
// ------------------------------------------------------------------

/** Rastreadores do usuário, na ordem em que foram cadastrados. */
function listar(usuario) {
    return listaDe(usuario).map((item) => ({ ...item }));
}

/** O usuário cadastrou esse IMEI? (aceita 15 ou 16 dígitos) */
function temImei(usuario, imei) {
    const normalizado = normalizarImei(imei);

    return (
        Boolean(normalizado) &&
        listaDe(usuario).some((item) => item.imei === normalizado)
    );
}

/** Conjunto dos IMEIs (16 dígitos) do usuário. */
function imeisDe(usuario) {
    return new Set(listaDe(usuario).map((item) => item.imei));
}

/** { value: rastreador } ou { error } */
function adicionar(usuario, dados) {
    const validado = validar(dados);

    if (validado.error) {
        return validado;
    }

    const lista = listaDe(usuario);

    if (lista.length >= MAX_POR_USUARIO) {
        return {
            error: `Limite de ${MAX_POR_USUARIO} rastreadores por usuário.`,
        };
    }

    if (lista.some((item) => item.imei === validado.value.imei)) {
        return { error: "Esse IMEI já está na sua lista." };
    }

    const agora = new Date().toISOString();

    const rastreador = {
        id: crypto.randomUUID(),
        nome: validado.value.nome,
        imei: validado.value.imei,
        criadoEm: agora,
        atualizadoEm: agora,
    };

    porUsuario.set(chave(usuario), [...lista, rastreador]);
    salvar();

    return { value: { ...rastreador } };
}

/** { value } ou { error, notFound? } */
function atualizar(usuario, id, dados) {
    const lista = listaDe(usuario);
    const indice = lista.findIndex((item) => item.id === id);

    if (indice === -1) {
        return { error: "Rastreador não encontrado.", notFound: true };
    }

    const validado = validar(dados);

    if (validado.error) {
        return validado;
    }

    const repetido = lista.some(
        (item) => item.id !== id && item.imei === validado.value.imei
    );

    if (repetido) {
        return { error: "Esse IMEI já está na sua lista." };
    }

    const atualizado = {
        ...lista[indice],
        nome: validado.value.nome,
        imei: validado.value.imei,
        atualizadoEm: new Date().toISOString(),
    };

    const nova = [...lista];
    nova[indice] = atualizado;

    porUsuario.set(chave(usuario), nova);
    salvar();

    return { value: { ...atualizado } };
}

/** true se removeu. */
function remover(usuario, id) {
    const lista = listaDe(usuario);
    const nova = lista.filter((item) => item.id !== id);

    if (nova.length === lista.length) {
        return false;
    }

    porUsuario.set(chave(usuario), nova);
    salvar();

    return true;
}

/** Apaga a lista inteira de um usuário (conta excluída). */
function removerUsuario(usuario) {
    carregar();

    if (!porUsuario.has(chave(usuario))) {
        return false;
    }

    porUsuario.delete(chave(usuario));
    salvar();

    return true;
}

/** Só para os testes: esquece o que está em memória. */
function _reiniciar() {
    porUsuario = null;
}

module.exports = {
    listar,
    temImei,
    imeisDe,
    adicionar,
    atualizar,
    remover,
    removerUsuario,
    normalizarImei,
    imeiParaExibir,
    NOME_MAX,
    MAX_POR_USUARIO,
    _reiniciar,
};
