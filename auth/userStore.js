// auth/userStore.js
//
// Usuários do monitor web. Ficam em data/users.json (fora do Git),
// com a senha guardada só como hash scrypt + sal — nunca em texto puro.
//
// Não existe usuário de fábrica. Na primeira vez que o servidor sobe
// sem nenhum usuário cadastrado, a tela de login (só rede interna)
// pede para criar o administrador: o nome e a senha são escolhidos por
// quem instalou. Esse primeiro usuário tem perfil "admin", que é o que
// dá acesso à parte de administração.
//
// Instalações antigas ainda podem ter o "admin/admin" criado pelas
// versões anteriores: na inicialização ele é marcado com trocarSenha,
// e o login só é liberado depois de trocar a senha.
//
// Perfil (tela Perfil do painel): nome de exibição e foto. O "usuario"
// (login) nunca muda: ele identifica a conta nas sessões, na lista de
// rastreadores e no histórico de comandos, e o usuário principal não
// pode ser renomeado.
//
// Gestão de usuários (tela Usuários, só admin; api/usuariosRoutes.js):
//   - principal: o primeiro administrador. Nunca é excluído, bloqueado
//     nem rebaixado (contas antigas: o admin mais antigo vira principal);
//   - ativo: false = bloqueado (não entra; as sessões caem);
//   - permissoes do perfil "usuario" (o admin pode tudo):
//       rastreadores  adicionar, renomear e remover da própria lista
//       comandos      "nenhum" | "consultas" | "completo"
//       alertas       mudar alertas e cercas (ver sempre pode)
//       historico     tela Histórico (rotas, paradas, posições do dia)
//       relatorios    tela Relatórios
//     Conferidas a cada pedido em api/escopoUsuario.js, api/commandRoutes.js
//     e api/webRoutes.js;
//   - o sistema nunca fica sem nenhum administrador ativo.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);

// USERS_FILE só existe para os testes não tocarem no arquivo real.
const ARQUIVO =
    process.env.USERS_FILE ||
    path.join(__dirname, "..", "data", "users.json");

const ARQUIVO_TMP = ARQUIVO + ".tmp";

const TAMANHO_HASH = 64;

const PERFIS = ["admin", "usuario"];

const SENHA_MIN = 8;
const SENHA_MAX = 512;
const USUARIO_MAX = 64;

// Contas sem "permissoes" (criadas antes da gestão de usuários) seguem
// podendo tudo, como antes.
const PERMISSOES_COMPLETAS = Object.freeze({
    rastreadores: true,
    comandos: "completo",
    alertas: true,
    historico: true,
    relatorios: true,
});

const NIVEIS_COMANDO = ["nenhum", "consultas", "completo"];

// Nome de exibição (perfil) e foto: o painel já manda a foto reduzida
// (256x256), bem abaixo do limite.
const NOME_MAX = 60;
const FOTO_MAX_BYTES = 150 * 1024;

// Assinatura do começo do arquivo de cada tipo de imagem aceito.
const TIPOS_FOTO = {
    "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    "image/webp": (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};

// Letras, números e . _ - @ (sem espaço): o nome aparece em log e no
// histórico de comandos.
const USUARIO_VALIDO = /^[A-Za-z0-9._@-]+$/;

// Usuário e senha que as versões antigas criavam sozinhas.
const LEGADO_USUARIO = "admin";
const LEGADO_SENHA = "admin";

/**
 * usuario (minúsculo) -> { usuario, perfil, sal, hash, criadoEm,
 *   trocarSenha?, nome?, foto?, principal?, ativo?, permissoes?,
 *   ultimoAcessoEm?, criadoPor? }
 */
const usuarios = new Map();

// Evita dois "primeiro administrador" criados ao mesmo tempo (o scrypt
// é assíncrono, então duas requisições poderiam passar pela checagem
// de "nenhum usuário" antes de qualquer uma gravar).
let configurando = false;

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

async function senhaConfere(registro, senha) {
    const sal = registro ? registro.sal : SAL_FALSO;
    const esperado = Buffer.from(registro ? registro.hash : HASH_FALSO, "hex");
    const recebido = Buffer.from(await gerarHash(senha, sal), "hex");

    return (
        Boolean(registro) &&
        esperado.length === recebido.length &&
        crypto.timingSafeEqual(esperado, recebido)
    );
}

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
// REGRAS
// ------------------------------------------------------------------

/** Devolve a mensagem de erro, ou null se o nome serve. */
function validarUsuario(usuario) {
    const nome = String(usuario || "").trim();

    if (!nome || nome.length > USUARIO_MAX) {
        return `O usuário deve ter de 1 a ${USUARIO_MAX} caracteres.`;
    }

    if (!USUARIO_VALIDO.test(nome)) {
        return "Use no usuário só letras, números e . _ - @ (sem espaço).";
    }

    return null;
}

/** Devolve a mensagem de erro, ou null se a senha serve. */
function validarSenha(usuario, senha) {
    if (typeof senha !== "string" || senha.length < SENHA_MIN) {
        return `A senha deve ter pelo menos ${SENHA_MIN} caracteres.`;
    }

    if (senha.length > SENHA_MAX) {
        return "Senha longa demais.";
    }

    if (senha.toLowerCase() === String(usuario || "").trim().toLowerCase()) {
        return "A senha não pode ser igual ao usuário.";
    }

    return null;
}

/** Nome de exibição limpo (espaços), ou lança erro com a mensagem. */
function limparNome(nome) {
    if (typeof nome !== "string") {
        throw new Error("Nome inválido.");
    }

    const limpo = nome.replace(/\s+/g, " ").trim();

    if (limpo.length > NOME_MAX) {
        throw new Error(`O nome deve ter no máximo ${NOME_MAX} caracteres.`);
    }

    if (/[\u0000-\u001f\u007f<>]/.test(limpo)) {
        throw new Error("O nome tem caracteres não permitidos.");
    }

    return limpo;
}

/** Permissões válidas; o que faltar ou vier errado fica como em `base`. */
function normalizarPermissoes(entrada, base = PERMISSOES_COMPLETAS) {
    const fonte = entrada && typeof entrada === "object" ? entrada : {};
    const bool = (valor, padrao) => (typeof valor === "boolean" ? valor : padrao);

    return {
        rastreadores: bool(fonte.rastreadores, base.rastreadores),
        comandos: NIVEIS_COMANDO.includes(fonte.comandos) ? fonte.comandos : base.comandos,
        alertas: bool(fonte.alertas, base.alertas),
        historico: bool(fonte.historico, base.historico),
        relatorios: bool(fonte.relatorios, base.relatorios),
    };
}

function ehAdminAtivo(registro) {
    return registro.perfil === "admin" && registro.ativo !== false;
}

// ------------------------------------------------------------------
// API PÚBLICA
// ------------------------------------------------------------------

async function criarUsuario({ usuario, senha, perfil, nome: nomeExibicao, permissoes, trocarSenha, criadoPor, principal }) {
    const nome = String(usuario || "").trim();

    const erroUsuario = validarUsuario(nome);

    if (erroUsuario) {
        throw new Error(erroUsuario);
    }

    if (!PERFIS.includes(perfil)) {
        throw new Error("Perfil inválido.");
    }

    const erroSenha = validarSenha(nome, senha);

    if (erroSenha) {
        throw new Error(erroSenha);
    }

    if (usuarios.has(nome.toLowerCase())) {
        throw new Error("Usuário já existe.");
    }

    if (nomeExibicao !== undefined && nomeExibicao !== "") {
        limparNome(nomeExibicao);
    }

    const sal = crypto.randomBytes(16).toString("hex");

    const registro = {
        usuario: nome,
        perfil,
        sal,
        hash: await gerarHash(senha, sal),
        criadoEm: new Date().toISOString(),
    };

    if (principal) registro.principal = true;
    if (criadoPor) registro.criadoPor = String(criadoPor);
    if (trocarSenha) registro.trocarSenha = true;

    if (nomeExibicao !== undefined && nomeExibicao !== "") {
        registro.nome = limparNome(nomeExibicao);
    }

    if (perfil === "usuario") {
        registro.permissoes = normalizarPermissoes(permissoes, PERMISSOES_COMPLETAS);
    }

    usuarios.set(nome.toLowerCase(), registro);
    salvar();

    return { usuario: registro.usuario, perfil: registro.perfil };
}

/**
 * Carrega os usuários do disco. Chamado uma vez na inicialização do
 * servidor. Sem nenhum usuário, só avisa: o administrador é criado
 * pela tela de login.
 */
async function initialize() {
    carregar();

    if (usuarios.size === 0) {
        console.warn(
            "[auth] Nenhum usuário cadastrado. Abra o monitor pela rede " +
                "interna (http://<ip-do-servidor>:<HTTP_PORT>/) para criar " +
                "o usuário administrador."
        );

        return;
    }

    // Contas de antes da gestão de usuários: o admin mais antigo é o
    // principal (nunca é excluído, bloqueado nem rebaixado).
    const lista = [...usuarios.values()];

    if (!lista.some((u) => u.principal)) {
        const maisAntigo = lista
            .filter((u) => u.perfil === "admin")
            .sort((a, b) => String(a.criadoEm || "").localeCompare(String(b.criadoEm || "")))[0];

        if (maisAntigo) {
            maisAntigo.principal = true;
            salvar();
        }
    }

    const legado = usuarios.get(LEGADO_USUARIO);

    if (
        legado &&
        !legado.trocarSenha &&
        (await senhaConfere(legado, LEGADO_SENHA))
    ) {
        legado.trocarSenha = true;
        salvar();
    }

    if (legado && legado.trocarSenha) {
        console.warn(
            `[auth] O usuário "${LEGADO_USUARIO}" ainda usa a senha padrão. ` +
                "O próximo login vai pedir uma senha nova."
        );
    }
}

/** true enquanto ninguém criou o primeiro usuário. */
function precisaConfigurar() {
    return usuarios.size === 0;
}

/**
 * Cria o primeiro usuário (perfil admin). Só funciona enquanto não
 * houver nenhum usuário: depois disso, lança erro com codigo
 * "JA_CONFIGURADO".
 */
async function criarPrimeiroAdmin({ usuario, senha }) {
    if (configurando || usuarios.size > 0) {
        const erro = new Error("O servidor já tem um usuário cadastrado.");
        erro.codigo = "JA_CONFIGURADO";
        throw erro;
    }

    configurando = true;

    try {
        return await criarUsuario({ usuario, senha, perfil: "admin", principal: true });
    } finally {
        configurando = false;
    }
}

/**
 * Confere usuário e senha. Devolve { usuario, perfil, trocarSenha }
 * ou null. Sempre roda o scrypt, exista o usuário ou não.
 */
async function verificar(usuario, senha) {
    const conta = await verificarLogin(usuario, senha);

    return conta && !conta.bloqueado ? conta : null;
}

/**
 * Como verificar(), mas diz quando a senha está certa e a conta está
 * bloqueada ({ usuario, bloqueado: true }): só o login usa, para mostrar
 * o motivo. Os outros (senha de comandos, configuração) usam verificar().
 */
async function verificarLogin(usuario, senha) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!(await senhaConfere(registro, senha))) {
        return null;
    }

    if (registro.ativo === false) {
        return { usuario: registro.usuario, perfil: registro.perfil, bloqueado: true };
    }

    return {
        usuario: registro.usuario,
        perfil: registro.perfil,
        trocarSenha: Boolean(registro.trocarSenha),
    };
}

/** Anota o último acesso (login). */
function registrarAcesso(usuario) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (registro) {
        registro.ultimoAcessoEm = new Date().toISOString();
        salvar();
    }
}

/**
 * Troca a senha de quem sabe a senha atual. Devolve { usuario, perfil }
 * ou null (usuário/senha atual errados). Senha nova fora das regras
 * lança erro com a mensagem para o usuário.
 */
async function trocarSenha(usuario, senhaAtual, senhaNova) {
    // A regra da senha nova vem ANTES de conferir a atual: se viesse
    // depois, "senha nova fraca" confirmaria que a atual estava certa.
    const erroSenha = validarSenha(usuario, senhaNova);

    if (erroSenha) {
        throw new Error(erroSenha);
    }

    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!(await senhaConfere(registro, senhaAtual))) {
        return null;
    }

    if (registro.ativo === false) {
        throw new Error("Usuário bloqueado pelo administrador.");
    }

    if (senhaNova === senhaAtual) {
        throw new Error("A senha nova deve ser diferente da atual.");
    }

    registro.sal = crypto.randomBytes(16).toString("hex");
    registro.hash = await gerarHash(senhaNova, registro.sal);
    registro.senhaAlteradaEm = new Date().toISOString();
    delete registro.trocarSenha;

    salvar();

    return { usuario: registro.usuario, perfil: registro.perfil };
}

// ------------------------------------------------------------------
// PERFIL (nome de exibição e foto)
// ------------------------------------------------------------------

/** { usuario, perfil, nome, foto } da conta (foto em data URL), ou null. */
function perfilDe(usuario) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!registro) {
        return null;
    }

    return {
        usuario: registro.usuario,
        perfil: registro.perfil,
        nome: registro.nome || "",
        foto: registro.foto || null,
        permissoes: permissoesDe(registro.usuario),
    };
}

/** O que a conta pode fazer (admin: tudo). null se não existe. */
function permissoesDe(usuario) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!registro) {
        return null;
    }

    if (registro.perfil === "admin") {
        return { ...PERMISSOES_COMPLETAS };
    }

    return normalizarPermissoes(registro.permissoes, PERMISSOES_COMPLETAS);
}

/** Troca o nome de exibição ("" apaga). Nome fora das regras lança erro. */
function alterarNome(usuario, nome) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!registro) {
        return null;
    }

    const limpo = limparNome(nome);

    if (limpo) {
        registro.nome = limpo;
    } else {
        delete registro.nome;
    }

    salvar();

    return perfilDe(usuario);
}

/**
 * Troca a foto (Buffer da imagem + tipo) ou apaga (dados null). A imagem
 * é conferida pelo começo do arquivo, não só pelo tipo informado.
 */
function alterarFoto(usuario, dados, tipo) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!registro) {
        return null;
    }

    if (dados === null) {
        delete registro.foto;
        delete registro.fotoAlteradaEm;
        salvar();

        return perfilDe(usuario);
    }

    const confere = TIPOS_FOTO[tipo];

    if (!Buffer.isBuffer(dados) || !confere || dados.length < 12 || !confere(dados)) {
        throw new Error("Envie uma imagem JPEG, PNG ou WebP.");
    }

    if (dados.length > FOTO_MAX_BYTES) {
        throw new Error(`Foto grande demais (máximo ${Math.round(FOTO_MAX_BYTES / 1024)} KB).`);
    }

    registro.foto = `data:${tipo};base64,${dados.toString("base64")}`;
    registro.fotoAlteradaEm = new Date().toISOString();
    salvar();

    return perfilDe(usuario);
}

// ------------------------------------------------------------------
// GESTÃO DE USUÁRIOS (só admin: api/usuariosRoutes.js)
// ------------------------------------------------------------------

/** Dados de uma conta para a tela Usuários (nunca o hash nem o sal). */
function publico(registro) {
    return {
        usuario: registro.usuario,
        nome: registro.nome || "",
        foto: registro.foto || null,
        perfil: registro.perfil,
        principal: Boolean(registro.principal),
        ativo: registro.ativo !== false,
        trocarSenha: Boolean(registro.trocarSenha),
        permissoes: permissoesDe(registro.usuario),
        criadoEm: registro.criadoEm || null,
        criadoPor: registro.criadoPor || null,
        ultimoAcessoEm: registro.ultimoAcessoEm || null,
        senhaAlteradaEm: registro.senhaAlteradaEm || null,
    };
}

function listarUsuarios() {
    return [...usuarios.values()]
        .map(publico)
        .sort((a, b) => Number(b.principal) - Number(a.principal) || a.usuario.localeCompare(b.usuario));
}

function usuarioPublico(usuario) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    return registro ? publico(registro) : null;
}

/** Quantos administradores ativos sobrariam sem `alvo` como admin ativo. */
function adminsAtivosSem(alvo) {
    return [...usuarios.values()].filter((u) => u !== alvo && ehAdminAtivo(u)).length;
}

/**
 * Muda nome, perfil, situação (ativo) e permissões de uma conta.
 * `quem` = admin que está mudando. Regras: o principal nunca é
 * rebaixado nem bloqueado; ninguém se rebaixa nem se bloqueia; o
 * sistema nunca fica sem administrador ativo. Lança erro com a
 * mensagem. Devolve { value, perfilMudou, bloqueou }.
 */
function atualizarUsuario(usuario, mudancas, quem) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!registro) {
        return null;
    }

    const fonte = mudancas && typeof mudancas === "object" ? mudancas : {};
    const proprio = String(quem || "").toLowerCase() === registro.usuario.toLowerCase();

    const perfil = fonte.perfil !== undefined ? fonte.perfil : registro.perfil;
    const ativo = fonte.ativo !== undefined ? fonte.ativo : registro.ativo !== false;

    if (!PERFIS.includes(perfil)) {
        throw new Error("Perfil inválido.");
    }

    if (typeof ativo !== "boolean") {
        throw new Error("Situação inválida.");
    }

    const rebaixa = registro.perfil === "admin" && perfil !== "admin";
    const bloqueia = registro.ativo !== false && ativo === false;

    if (registro.principal && (rebaixa || bloqueia)) {
        throw new Error("O usuário principal não pode ser rebaixado nem bloqueado.");
    }

    if (proprio && (rebaixa || bloqueia)) {
        throw new Error("Você não pode rebaixar nem bloquear a própria conta.");
    }

    if ((rebaixa || bloqueia) && ehAdminAtivo(registro) && adminsAtivosSem(registro) === 0) {
        throw new Error("O sistema precisa de pelo menos um administrador ativo.");
    }

    const nome = fonte.nome !== undefined ? limparNome(fonte.nome) : undefined;

    // Tudo validado: grava.
    if (nome !== undefined) {
        if (nome) registro.nome = nome;
        else delete registro.nome;
    }

    const perfilMudou = perfil !== registro.perfil;

    registro.perfil = perfil;

    if (ativo) delete registro.ativo;
    else registro.ativo = false;

    if (perfil === "usuario") {
        registro.permissoes = normalizarPermissoes(
            fonte.permissoes,
            normalizarPermissoes(registro.permissoes, PERMISSOES_COMPLETAS)
        );
    }

    salvar();

    return { value: publico(registro), perfilMudou, bloqueou: bloqueia };
}

/** O admin define uma senha nova (provisória, se exigirTroca). */
async function redefinirSenha(usuario, senhaNova, exigirTroca) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!registro) {
        return null;
    }

    const erroSenha = validarSenha(registro.usuario, senhaNova);

    if (erroSenha) {
        throw new Error(erroSenha);
    }

    registro.sal = crypto.randomBytes(16).toString("hex");
    registro.hash = await gerarHash(senhaNova, registro.sal);
    registro.senhaAlteradaEm = new Date().toISOString();

    if (exigirTroca) registro.trocarSenha = true;
    else delete registro.trocarSenha;

    salvar();

    return publico(registro);
}

/** Exclui a conta. Mesmas regras de atualizarUsuario. true se excluiu. */
function excluirUsuario(usuario, quem) {
    const registro = usuarios.get(String(usuario || "").toLowerCase());

    if (!registro) {
        return false;
    }

    if (registro.principal) {
        throw new Error("O usuário principal não pode ser excluído.");
    }

    if (String(quem || "").toLowerCase() === registro.usuario.toLowerCase()) {
        throw new Error("Você não pode excluir a própria conta.");
    }

    if (ehAdminAtivo(registro) && adminsAtivosSem(registro) === 0) {
        throw new Error("O sistema precisa de pelo menos um administrador ativo.");
    }

    usuarios.delete(registro.usuario.toLowerCase());
    salvar();

    return true;
}

module.exports = {
    initialize,
    verificarLogin,
    registrarAcesso,
    permissoesDe,
    normalizarPermissoes,
    listarUsuarios,
    usuarioPublico,
    atualizarUsuario,
    redefinirSenha,
    excluirUsuario,
    PERMISSOES_COMPLETAS,
    NIVEIS_COMANDO,
    perfilDe,
    alterarNome,
    alterarFoto,
    TIPOS_FOTO,
    FOTO_MAX_BYTES,
    NOME_MAX,
    verificar,
    criarUsuario,
    criarPrimeiroAdmin,
    precisaConfigurar,
    trocarSenha,
    validarUsuario,
    validarSenha,
    PERFIS,
    SENHA_MIN,
};
