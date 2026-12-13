// api/escopoUsuario.js
//
// Limita o que uma sessão do painel web enxerga e faz em /api. Roda
// depois do apiKeyMiddleware:
//
//   - aplicativo (x-api-key) e perfil admin: tudo, como sempre;
//   - perfil "usuario": só os IMEIs da própria lista
//     (data/userTrackerStore). Outro IMEI responde 404, igual a um
//     rastreador que não existe, sem revelar que ele está no servidor;
//   - e só o que as permissões da conta deixam (definidas pelo admin na
//     tela Usuários, auth/userStore.js), lidas a cada pedido:
//       historico   /tracker/:imei/history/*, positions, routes, stopped-locations
//       relatorios  /tracker/:imei/report
//       alertas     mudar settings e geofences (ver continua livre)
//       comandos    /tracker/:imei/comandos ("nenhum" bloqueia tudo; o
//                   nível "consultas" é conferido em api/commandRoutes.js)
//     Sem permissão: 403. req.permissoes fica para as rotas seguintes.
//
// /trackers continua respondendo, mas filtrado (ver api/routes.js, que
// usa req.imeisPermitidos).

const userTrackerStore = require("../data/userTrackerStore");
const userStore = require("../auth/userStore");

// /tracker/:imei/... e /location/:imei
const ROTA_COM_IMEI = /^\/(?:tracker|location)\/([^/]+)/;

// [padrão do resto do caminho depois de /tracker/:imei, métodos (null =
// todos), permissão exigida].
const REGRAS = [
    [/^\/(history|positions|routes|stopped-locations)(\/|$)/, null, (p) => p.historico, "Sem permissão para ver o histórico."],
    [/^\/report(\/|$)/, null, (p) => p.relatorios, "Sem permissão para ver os relatórios."],
    [/^\/(settings|geofences)(\/|$)/, ["PUT", "POST", "DELETE"], (p) => p.alertas, "Sem permissão para mudar alertas e cercas."],
    [/^\/comandos(\/|$)/, null, (p) => p.comandos !== "nenhum", "Sem permissão para comandos."],
];

function escopoDoUsuario(req, res, next) {
    const sessao = req.sessao;

    if (!sessao || sessao.perfil === "admin") {
        return next();
    }

    req.imeisPermitidos = userTrackerStore.imeisDe(sessao.usuario);

    const comImei = req.path.match(ROTA_COM_IMEI);

    // O IMEI só tem dígitos; qualquer outra coisa (inclusive %xx) já
    // não pertence à lista.
    if (comImei && !userTrackerStore.temImei(sessao.usuario, /^\d+$/.test(comImei[1]) ? comImei[1] : "")) {
        return res.status(404).json({ error: "Tracker não encontrado" });
    }

    // Sessão só existe para conta que existe (excluir a conta derruba as
    // sessões); sem registro, vale o de antes da gestão de usuários.
    const permissoes = userStore.permissoesDe(sessao.usuario) || userStore.PERMISSOES_COMPLETAS;

    req.permissoes = permissoes;

    if (comImei && req.path.startsWith("/tracker/")) {
        const resto = req.path.slice(comImei[0].length);

        for (const [padrao, metodos, permite, mensagem] of REGRAS) {
            if (padrao.test(resto) && (!metodos || metodos.includes(req.method)) && !permite(permissoes)) {
                return res.status(403).json({ error: mensagem });
            }
        }
    }

    next();
}

module.exports = escopoDoUsuario;
