// auth/userStore.js
//
// Usuários do monitor web. Ficam em data/users.json (fora do Git),
// com a senha guardada só como hash scrypt + sal — nunca em texto puro.
//
// Na primeira vez que o servidor sobe sem nenhum usuário cadastrado,
// é criado o usuário padrão:
//
//   usuário: admin   senha: admin   perfil: admin
//
// O perfil "admin" é o que dá acesso à parte de administração.
// Troque essa senha assim que possível.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);

const ARQUIVO = path.join(__dirname, "..", "data", "users.json");
const ARQUIVO_TMP = ARQUIVO + ".tmp";

const TAMANHO_HASH = 64;

const PERFIS = ["admin", "usuario"];

const USUARIO_PADRAO = {
    usuario: "admin",
    senha: "admin",
    perfil: "admin",
};

/** usuario (minúsculo) -> { usuario, perfil, sal, hash, criadoEm } */
const usuarios = new Map();

// ------------------------------------------------------------------
// HASH DE SENHA
// ------------------------------------------------------------------

async function gerarHash(senha, sal) {
    const buffer = await scrypt(String(senha), sal, TAMANHO_HASH);
    return buffer.toString("hex");
}

// Hash "de mentira" usado quando o usuário não existe: o servidor faz
// o mesmo trabalho de scrypt nos dois casos, então o tempo de resposta
// não revela se o usuário existe.
const SAL_FALSO = crypto.randomBytes(16).toString("hex");
const HASH_FALSO = crypto.randomBytes(TAMANHO_HASH).toString("hex");

// ------------------------------------------------------------------
// DISCO
// ------------------------------------------------------------------

function salvar() {
    const lista = [...usuarios.values()];

    fs.writeFileSync(ARQUIVO_TMP, JSON.stringify(lista, null, 2), "utf8");
    fs.renameSync(ARQUIVO_TMP, ARQUIVO);
}

function carregar() {
    usuarios.clear();

    if (!fs.existsSync(ARQUIVO)) {
        return;
    }

    try {
        const lista = JSON.parse(fs.readFileSync(ARQUIVO, "utf8"));

        for (const u of Array.isArray(lista) ? lista : []) {
            if (u && typeof u.usuario === "string" && u.hash && u.sal) {
                usuarios.set(u.usuario.toLowerCase(), u);
            }
        }
    } catch (error) {
        // Arquivo corrompido: não sobrescrevemos, para o administrador
        // poder recuperar. O login fica indisponível até corrigir.
        console.error(
            "[auth] Não consegui ler data/users.json:",
            error.message
        );

        throw error;
    }
}

// ------------------------------------------------------------------
// API PÚBLICA
// ------------------------------------------------------------------

async function criarUsuario({ usuario, senha, perfil }) {
    const nome = String(usuario || "").trim();

    if (!nome || nome.length > 64) {
        throw new Error("Usuário inválido.");
    }

    if (!PERFIS.includes(perfil)) {
        throw new Error("Perfil inválido.");
    }

    if (usuarios.has(nome.toLowerCase())) {
        throw new Error("Usuário já existe.");
    }

    const sal = crypto.randomBytes(16).toString("hex");

    const registro = {
        usuario: nome,
        perfil,
        sal,
        hash: await gerarHash(senha, sal),
        criadoEm: new Date().toISOString(),
    };

    usuarios.set(nome.toLowerCase(), registro);
    salvar();

    return { usuario: registro.usuario, perfil: registro.perfil };
}

/**
 * Carrega os usuários do disco e cria o admin padrão se não houver
 * nenhum. Chamado uma vez na inicialização do servidor.
 */
async function initialize() {
    carregar();

    if (usuarios.size > 0) {
        return;
    }

    await criarUsuario(USUARIO_PADRAO);

    console.warn(
        `[auth] Nenhum usuário cadastrado. Criado o usuário padrão ` +
            `"${USUARIO_PADRAO.usuario}" com senha "${USUARIO_PADRAO.senha}" ` +
            `(perfil ${USUARIO_PADRAO.perfil}). Troque essa senha.`
    );
}

/**
 * Confere usuário e senha. Devolve { usuario, perfil } ou null.
 * Sempre roda o scrypt, exista o usuário ou não.
 */
async function verificar(usuario, senha) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    const sal = registro ? registro.sal : SAL_FALSO;
    const esperado = Buffer.from(registro ? registro.hash : HASH_FALSO, "hex");
    const recebido = Buffer.from(await gerarHash(senha, sal), "hex");

    const confere =
        esperado.length === recebido.length &&
        crypto.timingSafeEqual(esperado, recebido);

    if (!registro || !confere) {
        return null;
    }

    return { usuario: registro.usuario, perfil: registro.perfil };
}

module.exports = {
    initialize,
    verificar,
    criarUsuario,
    PERFIS,
};
