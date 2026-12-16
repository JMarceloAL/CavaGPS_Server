// data/conectarAppStore.js
//
// URL da API que vai no QR "Conectar app" (tela Servidor > Conectar
// app). É o endereço que o CELULAR usa para chegar a este servidor: um
// IP da rede (http://192.168.1.17:3000) ou um DNS (https://meu.ddns.net).
// O servidor não tem como adivinhar qual o celular alcança, então o
// admin digita e ela fica salva para a próxima vez.
//
// Fica em data/conectar-app.json (fora do Git). Não é segredo, mas é
// configuração desta instalação.

const fs = require("fs");
const path = require("path");

// CONECTAR_APP_FILE só existe para os testes não tocarem no arquivo real.
const ARQUIVO =
    process.env.CONECTAR_APP_FILE ||
    path.join(__dirname, "conectar-app.json");

const ARQUIVO_TMP = ARQUIVO + ".tmp";

const URL_MAX = 200;

const ERRO_URL =
    "URL inválida. Use http:// ou https://, o IP ou o nome do servidor e a porta, se houver (ex.: http://192.168.1.17:3000).";

let config = null;

function carregar() {
    if (config) {
        return config;
    }

    config = { url: null };

    try {
        const dados = JSON.parse(fs.readFileSync(ARQUIVO, "utf8"));

        if (typeof dados?.url === "string" && normalizarUrl(dados.url)) {
            config.url = normalizarUrl(dados.url);
        }
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.error(
                "[conectar-app] Não consegui ler conectar-app.json:",
                error.message
            );
        }
    }

    return config;
}

/**
 * Padroniza a URL digitada, com as MESMAS regras do app
 * (normalizeApiUrl em src/services/storage/apiConfigStorage.ts): aceita
 * "/api" ou "/" no final e sem o "https://" (assume https). Devolve null
 * se não for um endereço http(s) válido — assim o QR nunca leva uma URL
 * que o app recusaria.
 */
function normalizarUrl(valor) {
    let url = typeof valor === "string" ? valor.trim() : "";

    if (!url || url.length > URL_MAX) {
        return null;
    }

    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
        url = `https://${url}`;
    }

    url = url.replace(/\/+$/, "").replace(/\/api$/i, "").replace(/\/+$/, "");

    // esquema://host[:porta][/caminho], sem espaços, query ou fragmento
    if (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[^\s?#]*)?$/i.test(url)) {
        return null;
    }

    return url.replace(/^https?/i, (esquema) => esquema.toLowerCase());
}

/** URL salva (já padronizada) ou null. */
function url() {
    return carregar().url;
}

/** Padroniza e grava. Devolve { value: url } ou { error }. */
function salvarUrl(valor) {
    const normalizada = normalizarUrl(valor);

    if (!normalizada) {
        return { error: ERRO_URL };
    }

    carregar().url = normalizada;

    // Escrita atômica (arquivo temporário + rename).
    fs.writeFileSync(
        ARQUIVO_TMP,
        JSON.stringify({ versao: 1, url: normalizada }, null, 2),
        "utf8"
    );
    fs.renameSync(ARQUIVO_TMP, ARQUIVO);

    return { value: normalizada };
}

/** Só para os testes. */
function _reiniciar() {
    config = null;
}

module.exports = {
    url,
    salvarUrl,
    normalizarUrl,
    URL_MAX,
    ERRO_URL,
    _reiniciar,
};
