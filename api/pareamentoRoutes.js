// api/pareamentoRoutes.js
//
// O aplicativo leu o QR "Conectar app" (tela Servidor > Conectar app) e
// troca o token do QR pela configuração do servidor:
//
//   POST /api/app/pareamento   { token }
//     -> { url, apiKey, rastreadores: [{ nome, imei }] }
//
// SEM x-api-key (é justamente para buscá-la): quem autoriza é o token,
// de uso único e 10 minutos (auth/pareamentoStore.js). Montada antes de
// api/routes.js e fora do bloco "só rede interna", porque o celular pode
// chegar pela internet (DNS) e não só pelo Wi-Fi de casa.
//
// O IMEI vai com 15 dígitos (como o app guarda, src/types/Tracker.ts).
// O app junta a lista com a dele pelo IMEI; o telefone do chip (SMS)
// não existe no servidor.

const express = require("express");

const pareamentoStore = require("../auth/pareamentoStore");
const userTrackerStore = require("../data/userTrackerStore");
const { contextoDoPedido, semCache } = require("../auth/security");

const router = express.Router();

router.use((req, res, next) => {
    semCache(res);
    next();
});

router.post("/pareamento", (req, res) => {
    const ip = contextoDoPedido(req).ip;

    if (!process.env.API_KEY) {
        console.error("API_KEY não configurada no .env");
        return res.status(500).json({ error: "Servidor mal configurado" });
    }

    const resultado = pareamentoStore.usar((req.body || {}).token);

    if (resultado.error) {
        console.warn(`[app] QR de conexão recusado (ip=${ip})`);
        return res.status(410).json({ error: resultado.error });
    }

    const registro = resultado.value;
    const escolhidos = new Set(registro.rastreadores);

    // Lida agora (não na hora do QR): nome editado ou rastreador removido
    // da lista nesse meio tempo já vale.
    const rastreadores = userTrackerStore
        .listar(registro.usuario)
        .filter((item) => escolhidos.has(item.id))
        .map((item) => ({
            nome: item.nome,
            imei: userTrackerStore.imeiParaExibir(item.imei),
        }));

    console.log(
        `[app] Aplicativo conectado pelo QR de ${registro.usuario} (${rastreadores.length} rastreador(es), ip=${ip})`
    );

    res.json({
        url: registro.url,
        apiKey: process.env.API_KEY,
        rastreadores,
    });
});

module.exports = router;
