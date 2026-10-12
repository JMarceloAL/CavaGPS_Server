// data/appendBuffer.js
//
// Acrescenta linhas a arquivos de texto em lote. Usado pelo log bruto
// (data/raw) e pelo histórico de posições (data/positions), que recebem
// uma linha a cada pacote: em vez de abrir o arquivo a cada linha, junta
// tudo na memória e grava de segundo em segundo.
//
// Ao encerrar o processo (Ctrl+C, restart), o que estiver pendente é
// gravado de forma síncrona.

const fs = require("fs");
const path = require("path");

const FLUSH_MS = 1000;

function criarAppender(nome) {
    // arquivo -> [linhas]
    const pendentes = new Map();
    let timer = null;
    let gravando = Promise.resolve();

    function tirarPendentes() {
        const lote = [...pendentes.entries()];
        pendentes.clear();
        return lote;
    }

    function gravarLote(lote) {
        gravando = gravando.then(async () => {
            for (const [arquivo, linhas] of lote) {
                try {
                    await fs.promises.mkdir(path.dirname(arquivo), { recursive: true });
                    await fs.promises.appendFile(arquivo, linhas.join(""), "utf8");
                } catch (error) {
                    console.error(`[${nome}] Erro ao gravar ${arquivo}:`, error.message);
                }
            }
        });

        return gravando;
    }

    function agendar() {
        if (timer) {
            return;
        }

        timer = setTimeout(() => {
            timer = null;
            gravarLote(tirarPendentes());
        }, FLUSH_MS);

        // Não segura o processo vivo só por causa disso.
        timer.unref?.();
    }

    function adicionar(arquivo, linha) {
        if (!pendentes.has(arquivo)) {
            pendentes.set(arquivo, []);
        }

        pendentes.get(arquivo).push(linha.endsWith("\n") ? linha : `${linha}\n`);

        agendar();
    }

    /** Grava o que estiver pendente agora (assíncrono). */
    function flush() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }

        return gravarLote(tirarPendentes());
    }

    function flushSync() {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }

        for (const [arquivo, linhas] of tirarPendentes()) {
            try {
                fs.mkdirSync(path.dirname(arquivo), { recursive: true });
                fs.appendFileSync(arquivo, linhas.join(""), "utf8");
            } catch (error) {
                console.error(`[${nome}] Erro ao gravar ${arquivo}:`, error.message);
            }
        }
    }

    process.on("exit", flushSync);

    return { adicionar, flush, flushSync };
}

module.exports = { criarAppender };
