// api/usuariosRoutes.js
//
// Gestão de usuários do painel (tela Usuários, só admin). Montada em
// /admin/api/usuarios, dentro de api/adminRoutes.js (que já passa tudo
// por exigirAdmin).
//
//   GET    /                                  contas + sessões abertas + rastreadores de cada uma
//   GET    /rastreadores                      IMEIs que o servidor conhece (para atribuir)
//   POST   /                                  { usuario, nome, senha, perfil, trocarSenha, permissoes, rastreadores: [{ nome, imei }] }
//   PUT    /:usuario                          { nome?, perfil?, ativo?, permissoes? }
//   POST   /:usuario/senha                    { senha, exigirTroca } (senha provisória)
//   POST   /:usuario/encerrar-sessoes         derruba as sessões abertas
//   DELETE /:usuario                          exclui a conta e a lista de rastreadores dela
//   POST   /:usuario/rastreadores             { nome, imei }
//   PUT    /:usuario/rastreadores/:id         { nome, imei }
//   DELETE /:usuario/rastreadores/:id
//
// As regras (principal, a própria conta, nunca sem admin ativo) ficam em
// auth/userStore.js. Mudar o perfil, bloquear, trocar a senha ou excluir
// derruba as sessões da conta (a sessão guarda o perfil do login); as
// permissões valem no próximo pedido, sem derrubar ninguém.

const express = require("express");

const userStore = require("../auth/userStore");
const sessionStore = require("../auth/sessionStore");
const commandSessionStore = require("../auth/commandSessionStore");
const userTrackerStore = require("../data/userTrackerStore");
const trackerStore = require("../data/trackerStore");

const router = express.Router();

// As mensagens do userTrackerStore falam com o próprio dono da lista.
function mensagemLista(texto) {
    return String(texto || "").replace("na sua lista", "na lista deste usuário");
}

function rastreadoresDe(usuario) {
    return userTrackerStore.listar(usuario).map((item) => ({
        id: item.id,
        nome: item.nome,
        imei: item.imei,
        imeiExibicao: userTrackerStore.imeiParaExibir(item.imei),
    }));
}

function completo(conta, resumoSessoes = sessionStore.resumoPorUsuario()) {
    const sessoes = resumoSessoes.get(conta.usuario.toLowerCase());

    return {
        ...conta,
        sessoes: sessoes ? sessoes.sessoes : 0,
        ultimaAtividadeEm: sessoes && sessoes.ultimoUso ? new Date(sessoes.ultimoUso).toISOString() : null,
        rastreadores: rastreadoresDe(conta.usuario),
    };
}

function derrubarSessoes(usuario) {
    return sessionStore.destruirPorUsuario(usuario) + commandSessionStore.destruirPorUsuario(usuario);
}

/** A conta do parâmetro, ou responde 404. */
function contaOu404(req, res) {
    const conta = userStore.usuarioPublico(req.params.usuario);

    if (!conta) {
        res.status(404).json({ error: "Usuário não encontrado." });
        return null;
    }

    return conta;
}

// ------------------------------------------------------------------
// LISTA
// ------------------------------------------------------------------

router.get("/", (req, res) => {
    const resumo = sessionStore.resumoPorUsuario();

    res.json({
        usuarios: userStore.listarUsuarios().map((conta) => completo(conta, resumo)),
        niveisComando: userStore.NIVEIS_COMANDO,
        maxRastreadores: userTrackerStore.MAX_POR_USUARIO,
    });
});

/** IMEIs do servidor, com o nome que as listas dos usuários dão a cada um. */
router.get("/rastreadores", (req, res) => {
    const nomes = new Map();

    for (const conta of userStore.listarUsuarios()) {
        for (const item of userTrackerStore.listar(conta.usuario)) {
            if (!nomes.has(item.imei)) nomes.set(item.imei, item.nome);
        }
    }

    const doServidor = trackerStore.getAllTrackers().map((t) => ({
        imei: t.imei,
        imeiExibicao: userTrackerStore.imeiParaExibir(t.imei),
        nome: nomes.get(t.imei) || "",
        online: Boolean(t.online),
        lastSeen: t.lastSeen || null,
    }));

    // Cadastrados em alguma lista, mas que nunca se conectaram.
    const conhecidos = new Set(doServidor.map((t) => t.imei));

    for (const [imei, nome] of nomes) {
        if (!conhecidos.has(imei)) {
            doServidor.push({ imei, imeiExibicao: userTrackerStore.imeiParaExibir(imei), nome, online: false, lastSeen: null });
        }
    }

    res.json({ rastreadores: doServidor });
});

// ------------------------------------------------------------------
// CRIAR, MUDAR, EXCLUIR
// ------------------------------------------------------------------

router.post("/", async (req, res, next) => {
    const corpo = req.body || {};

    try {
        const criada = await userStore.criarUsuario({
            usuario: corpo.usuario,
            senha: corpo.senha,
            perfil: corpo.perfil,
            nome: typeof corpo.nome === "string" ? corpo.nome : undefined,
            permissoes: corpo.permissoes,
            trocarSenha: corpo.trocarSenha !== false,
            criadoPor: req.sessao.usuario,
        });

        // Rastreadores já na criação; os que falharem voltam como aviso.
        const avisos = [];

        for (const item of Array.isArray(corpo.rastreadores) ? corpo.rastreadores : []) {
            const resultado = userTrackerStore.adicionar(criada.usuario, item);

            if (resultado.error) avisos.push(`${item && item.imei ? item.imei : "?"}: ${mensagemLista(resultado.error)}`);
        }

        console.log(`[admin] Usuário criado: ${criada.usuario} (${criada.perfil}) por ${req.sessao.usuario}`);

        res.status(201).json({ usuario: completo(userStore.usuarioPublico(criada.usuario)), avisos });
    } catch (error) {
        if (error && error.message && !error.code) {
            return res.status(400).json({ error: error.message });
        }

        next(error);
    }
});

router.put("/:usuario", (req, res) => {
    if (!contaOu404(req, res)) return;

    const corpo = req.body || {};
    const mudancas = {};

    for (const campo of ["nome", "perfil", "ativo", "permissoes"]) {
        if (corpo[campo] !== undefined) mudancas[campo] = corpo[campo];
    }

    let resultado;

    try {
        resultado = userStore.atualizarUsuario(req.params.usuario, mudancas, req.sessao.usuario);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }

    let derrubadas = 0;

    if (resultado.perfilMudou || resultado.bloqueou) {
        derrubadas = derrubarSessoes(resultado.value.usuario);
    }

    console.log(
        `[admin] Usuário ${resultado.value.usuario} alterado por ${req.sessao.usuario}: ${Object.keys(mudancas).join(", ")}` +
            (derrubadas ? ` (sessões encerradas: ${derrubadas})` : "")
    );

    res.json(completo(resultado.value));
});

router.post("/:usuario/senha", async (req, res, next) => {
    if (!contaOu404(req, res)) return;

    const corpo = req.body || {};

    try {
        const conta = await userStore.redefinirSenha(req.params.usuario, corpo.senha, corpo.exigirTroca !== false);

        // A própria sessão do admin fica (se ele redefiniu a própria senha aqui).
        const derrubadas = conta.usuario.toLowerCase() === req.sessao.usuario.toLowerCase() ? 0 : derrubarSessoes(conta.usuario);

        console.log(`[admin] Senha de ${conta.usuario} redefinida por ${req.sessao.usuario} (sessões encerradas: ${derrubadas})`);

        res.json(completo(conta));
    } catch (error) {
        if (error && error.message) {
            return res.status(400).json({ error: error.message });
        }

        next(error);
    }
});

router.post("/:usuario/encerrar-sessoes", (req, res) => {
    const conta = contaOu404(req, res);

    if (!conta) return;

    if (conta.usuario.toLowerCase() === req.sessao.usuario.toLowerCase()) {
        return res.status(400).json({ error: "Para sair da sua própria conta, use Sair." });
    }

    const derrubadas = derrubarSessoes(conta.usuario);

    console.log(`[admin] Sessões de ${conta.usuario} encerradas por ${req.sessao.usuario}: ${derrubadas}`);

    res.json({ encerradas: derrubadas, usuario: completo(userStore.usuarioPublico(conta.usuario)) });
});

router.delete("/:usuario", (req, res) => {
    const conta = contaOu404(req, res);

    if (!conta) return;

    try {
        userStore.excluirUsuario(conta.usuario, req.sessao.usuario);
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }

    userTrackerStore.removerUsuario(conta.usuario);
    derrubarSessoes(conta.usuario);

    console.log(`[admin] Usuário ${conta.usuario} excluído por ${req.sessao.usuario}`);

    res.json({ removed: true });
});

// ------------------------------------------------------------------
// RASTREADORES DE UM USUÁRIO
// ------------------------------------------------------------------

function respostaLista(res, resultado, conta, status = 200) {
    if (resultado.error) {
        return res.status(resultado.notFound ? 404 : 400).json({ error: mensagemLista(resultado.error) });
    }

    return res.status(status).json(completo(userStore.usuarioPublico(conta.usuario)));
}

router.post("/:usuario/rastreadores", (req, res) => {
    const conta = contaOu404(req, res);

    if (conta) respostaLista(res, userTrackerStore.adicionar(conta.usuario, req.body), conta, 201);
});

router.put("/:usuario/rastreadores/:id", (req, res) => {
    const conta = contaOu404(req, res);

    if (conta) respostaLista(res, userTrackerStore.atualizar(conta.usuario, req.params.id, req.body), conta);
});

router.delete("/:usuario/rastreadores/:id", (req, res) => {
    const conta = contaOu404(req, res);

    if (!conta) return;

    if (!userTrackerStore.remover(conta.usuario, req.params.id)) {
        return res.status(404).json({ error: "Rastreador não encontrado." });
    }

    res.json(completo(userStore.usuarioPublico(conta.usuario)));
});

module.exports = router;
