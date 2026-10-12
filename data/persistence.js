// data/persistence.js
//
// Persistência simples em arquivo JSON. Sem dependências nativas,
// não precisa de banco de dados instalado — só grava/lê um arquivo
// no disco, então os dados sobrevivem a reinícios do servidor ou
// quedas de energia (com escrita atômica pra evitar corromper o
// arquivo se a energia cair no meio de uma gravação).

const fs = require("fs");
const path = require("path");

const DATA_FILE = path.join(__dirname, "store.json");
const TMP_FILE = path.join(__dirname, "store.json.tmp");

const DEBOUNCE_MS = 2000;

let pendingTimer = null;
let getSnapshot = null;

/**
 * Lê o arquivo de dados do disco de forma síncrona.
 * Chamado uma única vez, na inicialização do servidor.
 */
function load() {
    try {
        if (!fs.existsSync(DATA_FILE)) {
            return {};
        }

        const raw = fs.readFileSync(DATA_FILE, "utf8");

        if (!raw.trim()) {
            return {};
        }

        return JSON.parse(raw);
    } catch (error) {
        console.error(
            "[persistence] Erro ao carregar store.json, iniciando vazio:",
            error.message
        );

        // Guarda o arquivo corrompido para inspeção, em vez de
        // simplesmente sobrescrever e perder o que tinha nele.
        try {
            const backupPath = `${DATA_FILE}.corrupted-${Date.now()}`;
            fs.copyFileSync(DATA_FILE, backupPath);
            console.error(
                `[persistence] Backup do arquivo corrompido salvo em: ${backupPath}`
            );
        } catch {
            // Se nem o backup der certo, segue em frente mesmo assim.
        }

        return {};
    }
}

/**
 * Grava o snapshot atual no disco de forma atômica: escreve em um
 * arquivo temporário e só então renomeia por cima do arquivo real.
 * Isso evita que uma queda de energia no meio da escrita deixe o
 * arquivo de dados corrompido/truncado.
 */
function writeNow(data) {
    try {
        fs.writeFileSync(TMP_FILE, JSON.stringify(data), "utf8");
        fs.renameSync(TMP_FILE, DATA_FILE);
    } catch (error) {
        console.error(
            "[persistence] Erro ao salvar store.json:",
            error.message
        );
    }
}

/**
 * Registra a função que sabe montar o snapshot atual dos dados
 * (chamada pelo trackerStore uma única vez, na inicialização).
 */
function configure(snapshotFn) {
    getSnapshot = snapshotFn;
}

/**
 * Agenda uma gravação em disco daqui a pouco (debounce). Usado
 * para eventos frequentes (GPS, heartbeat) — evita gravar no
 * disco várias vezes por segundo, mas ainda garante que o atraso
 * máximo de dados perdidos numa queda de energia seja pequeno.
 */
function schedule() {
    if (pendingTimer) {
        return;
    }

    pendingTimer = setTimeout(() => {
        pendingTimer = null;

        if (getSnapshot) {
            writeNow(getSnapshot());
        }
    }, DEBOUNCE_MS);
}

/**
 * Grava imediatamente, sem esperar o debounce. Usado para eventos
 * importantes (início/fim de rota, alarme) onde não queremos
 * correr o risco de perder o dado numa queda de energia que
 * aconteça nos segundos seguintes.
 */
function flush() {
    if (pendingTimer) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
    }

    if (getSnapshot) {
        writeNow(getSnapshot());
    }
}

/**
 * Garante que os dados mais recentes sejam gravados mesmo se o
 * processo for encerrado normalmente (Ctrl+C, restart do gerenciador
 * de processos etc.). Não cobre quedas de energia abruptas — mas
 * para esses casos o pior cenário já é só perder os últimos
 * ~2 segundos de dados não críticos, graças ao debounce curto.
 */
function attachExitHandlers() {
    process.on("exit", () => {
        flush();
    });

    process.on("SIGINT", () => {
        flush();
        process.exit(0);
    });

    process.on("SIGTERM", () => {
        flush();
        process.exit(0);
    });
}

module.exports = {
    load,
    configure,
    schedule,
    flush,
    attachExitHandlers,
};