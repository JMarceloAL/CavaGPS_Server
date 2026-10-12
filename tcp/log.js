// tcp/log.js
//
// Saída de log da parte TCP: cada mensagem vai para o console do
// servidor E para o terminal do monitor web (WebSocket, tipo TERMINAL).
// Antes cada mensagem era escrita duas vezes (console.log +
// broadcastTerminal); agora é uma chamada só.

function criarLog(realtime) {
    function enviar(metodo, partes) {
        const texto = partes
            .map((parte) => (typeof parte === "string" ? parte : JSON.stringify(parte)))
            .join(" ");

        console[metodo](texto);
        realtime?.broadcastTerminal(texto);
    }

    return {
        info: (...partes) => enviar("log", partes),
        aviso: (...partes) => enviar("warn", partes),
        erro: (...partes) => enviar("error", partes),
    };
}

/**
 * Objeto de pacote formatado em várias linhas, como no terminal antigo
 * (Buffer vira "<Buffer aa bb>").
 */
function formatarInfoParaTerminal(info) {
    const entradas = Object.entries(info);

    const linhas = entradas.map(([chave, valor], index) => {
        let valorFormatado;

        if (Buffer.isBuffer(valor)) {
            valorFormatado = `<Buffer ${valor.toString("hex").match(/.{1,2}/g)?.join(" ") || ""}>`;
        } else if (typeof valor === "string") {
            valorFormatado = `'${valor}'`;
        } else if (valor === undefined) {
            valorFormatado = "undefined";
        } else if (valor === null || typeof valor !== "object") {
            valorFormatado = String(valor);
        } else {
            try {
                valorFormatado = JSON.stringify(valor);
            } catch {
                valorFormatado = String(valor);
            }
        }

        const virgula = index < entradas.length - 1 ? "," : "";

        return `  ${chave}: ${valorFormatado}${virgula}`;
    });

    return ["{", ...linhas, "}"].join("\n");
}

module.exports = { criarLog, formatarInfoParaTerminal };
