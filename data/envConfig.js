// data/envConfig.js
//
// Configuração do servidor editável pela tela Servidor > Configuração
// (só admin, rotas em api/adminRoutes.js): API_KEY, MAPTILER_KEY,
// TCP_PORT e HTTP_PORT, gravadas no .env.
//
//   - API_KEY e MAPTILER_KEY valem na hora: o middleware da API, o
//     WebSocket e /web/api/config leem process.env a cada pedido;
//   - as portas só valem depois de reiniciar (server.js abre as portas
//     uma vez, na inicialização).
//
// O .env é reescrito mexendo só nessas linhas: comentários e as outras
// variáveis (sessão, CORS, proxy...) ficam como estão. Escrita atômica
// (arquivo temporário + rename). É o mesmo arquivo que o dotenv leu
// (.env da pasta de onde o servidor foi iniciado); ENV_FILE só existe
// para os testes.

const fs = require("fs");
const path = require("path");

const ARQUIVO = process.env.ENV_FILE || path.resolve(process.cwd(), ".env");

// Padrões de server.js.
const PORTA_TCP_PADRAO = 5000;
const PORTA_HTTP_PADRAO = 3000;

// As portas abertas agora (server.js já leu o .env quando este módulo
// carrega).
const PORTAS_EM_USO = {
    tcp: Number(process.env.TCP_PORT) || PORTA_TCP_PADRAO,
    http: Number(process.env.HTTP_PORT) || PORTA_HTTP_PADRAO,
};

const API_KEY_MIN = 16;
const API_KEY_MAX = 128;

// Vai num header HTTP: sem espaço nem aspas.
const API_KEY_VALIDA = /^[A-Za-z0-9._~-]+$/;
const MAPTILER_VALIDA = /^[A-Za-z0-9_-]{8,128}$/;

// ------------------------------------------------------------------
// .env
// ------------------------------------------------------------------

function lerArquivo() {
    try {
        return fs.readFileSync(ARQUIVO, "utf8");
    } catch (error) {
        if (error.code === "ENOENT") return "";
        throw error;
    }
}

/** Valor de uma variável no .env (sem aspas), ou undefined. */
function lerDoArquivo(texto, chave) {
    const linha = texto.split(/\r?\n/).find((l) => new RegExp(`^\\s*(export\\s+)?${chave}\\s*=`).test(l));

    if (linha === undefined) return undefined;

    return linha.replace(/^[^=]*=/, "").trim().replace(/^(["'])(.*)\1$/, "$2");
}

/** Troca (ou acrescenta) as variáveis no .env, mantendo o resto. */
function gravarNoArquivo(valores) {
    const texto = lerArquivo();
    const quebra = texto.includes("\r\n") ? "\r\n" : "\n";
    const linhas = texto ? texto.split(/\r?\n/) : [];

    for (const [chave, valor] of Object.entries(valores)) {
        const padrao = new RegExp(`^\\s*(export\\s+)?${chave}\\s*=`);
        const indice = linhas.findIndex((l) => padrao.test(l));
        const nova = `${chave}=${valor}`;

        if (indice >= 0) {
            linhas[indice] = nova;
        } else {
            // Antes da linha vazia do fim, se houver.
            const fim = linhas.length && linhas[linhas.length - 1] === "" ? linhas.length - 1 : linhas.length;

            linhas.splice(fim, 0, nova);
        }
    }

    let saida = linhas.join(quebra);

    if (!saida.endsWith(quebra)) saida += quebra;

    const temporario = `${ARQUIVO}.tmp`;

    fs.writeFileSync(temporario, saida, { encoding: "utf8", mode: 0o600 });

    // Mantém as permissões do .env original.
    try {
        fs.chmodSync(temporario, fs.statSync(ARQUIVO).mode);
    } catch {
        /* .env novo, ou sistema sem chmod */
    }

    fs.renameSync(temporario, ARQUIVO);
}

// ------------------------------------------------------------------
// REGRAS
// ------------------------------------------------------------------

function validarApiKey(valor) {
    if (typeof valor !== "string" || valor.length < API_KEY_MIN || valor.length > API_KEY_MAX) {
        return `A chave da API deve ter de ${API_KEY_MIN} a ${API_KEY_MAX} caracteres.`;
    }

    if (!API_KEY_VALIDA.test(valor)) {
        return "Use na chave da API só letras, números e . _ ~ - (sem espaço).";
    }

    return null;
}

function validarMapTiler(valor) {
    if (typeof valor !== "string") return "Chave do MapTiler inválida.";
    if (valor === "") return null;

    return MAPTILER_VALIDA.test(valor) ? null : "A chave do MapTiler tem de 8 a 128 letras, números, _ ou -.";
}

function validarPorta(valor, nome) {
    const porta = Number(valor);

    if (!Number.isInteger(porta) || porta < 1 || porta > 65535) {
        return `A porta ${nome} deve ser um número de 1 a 65535.`;
    }

    return null;
}

/** "abcd1234...wxyz" -> "…wxyz" (nunca a chave inteira). */
function finalDa(valor) {
    return valor ? `…${valor.slice(-4)}` : "";
}

// ------------------------------------------------------------------
// API
// ------------------------------------------------------------------

/** O que a tela mostra: chaves mascaradas, portas salvas e em uso. */
function resumo() {
    const texto = lerArquivo();
    const tcpSalva = Number(lerDoArquivo(texto, "TCP_PORT")) || PORTA_TCP_PADRAO;
    const httpSalva = Number(lerDoArquivo(texto, "HTTP_PORT")) || PORTA_HTTP_PADRAO;

    return {
        apiKey: { definida: Boolean(process.env.API_KEY), final: finalDa(process.env.API_KEY) },
        mapTilerKey: { definida: Boolean(process.env.MAPTILER_KEY), final: finalDa(process.env.MAPTILER_KEY) },
        portas: {
            tcp: { emUso: PORTAS_EM_USO.tcp, salva: tcpSalva },
            http: { emUso: PORTAS_EM_USO.http, salva: httpSalva },
        },
        reiniciarParaAplicar: tcpSalva !== PORTAS_EM_USO.tcp || httpSalva !== PORTAS_EM_USO.http,
    };
}

/**
 * Valida e grava. `mudancas`: { apiKey?, mapTilerKey?, tcpPort?, httpPort? }
 * (campo ausente = não mexe). Devolve { value: resumo } ou { error }.
 */
function salvar(mudancas) {
    const fonte = mudancas && typeof mudancas === "object" ? mudancas : {};
    const valores = {};

    if (fonte.apiKey !== undefined) {
        const erro = validarApiKey(fonte.apiKey);

        if (erro) return { error: erro };

        valores.API_KEY = fonte.apiKey;
    }

    if (fonte.mapTilerKey !== undefined) {
        const chave = typeof fonte.mapTilerKey === "string" ? fonte.mapTilerKey.trim() : fonte.mapTilerKey;
        const erro = validarMapTiler(chave);

        if (erro) return { error: erro };

        valores.MAPTILER_KEY = chave;
    }

    const atual = resumo().portas;
    const tcp = fonte.tcpPort !== undefined ? fonte.tcpPort : atual.tcp.salva;
    const http = fonte.httpPort !== undefined ? fonte.httpPort : atual.http.salva;

    if (fonte.tcpPort !== undefined || fonte.httpPort !== undefined) {
        const erro = validarPorta(tcp, "TCP") || validarPorta(http, "HTTP");

        if (erro) return { error: erro };

        if (Number(tcp) === Number(http)) {
            return { error: "A porta TCP (rastreadores) e a HTTP (painel e API) precisam ser diferentes." };
        }

        if (fonte.tcpPort !== undefined) valores.TCP_PORT = String(Number(tcp));
        if (fonte.httpPort !== undefined) valores.HTTP_PORT = String(Number(http));
    }

    if (!Object.keys(valores).length) {
        return { error: "Nada para salvar." };
    }

    gravarNoArquivo(valores);

    // As chaves valem na hora; as portas, só depois de reiniciar.
    if (valores.API_KEY !== undefined) process.env.API_KEY = valores.API_KEY;
    if (valores.MAPTILER_KEY !== undefined) process.env.MAPTILER_KEY = valores.MAPTILER_KEY;

    return { value: resumo() };
}

module.exports = {
    resumo,
    salvar,
    validarApiKey,
    API_KEY_MIN,
    API_KEY_MAX,
    ARQUIVO,
};
