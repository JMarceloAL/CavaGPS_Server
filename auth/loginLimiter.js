// auth/loginLimiter.js
//
// Freio contra força bruta na tela de login. Com senhas escolhidas por
// pessoas (e contas antigas ainda com admin/admin), tentativa ilimitada seria o
// ponto mais fraco do sistema.
//
// Três camadas:
//   1. Bloqueio progressivo por IP (1min -> 5min -> 15min -> 1h).
//   2. Freio global: se o servidor inteiro estiver apanhando muitas
//      tentativas por minuto, todo mundo passa a esperar mais.
//   3. Atraso aleatório em TODA tentativa, para não dar pistas de
//      tempo sobre usuário certo/errado.

const MAX_FALHAS = 5;
const JANELA_MS = 15 * 60 * 1000;

const ESCADA_BLOQUEIO_MS = [
    60 * 1000,
    5 * 60 * 1000,
    15 * 60 * 1000,
    60 * 60 * 1000,
];

const MAX_FALHAS_GLOBAIS_POR_MINUTO = 30;

/** ip -> { falhas, primeiraFalhaEm, bloqueadoAte, nivel } */
const porIp = new Map();

let falhasGlobais = 0;
let janelaGlobalEm = Date.now();

function agora() {
    return Date.now();
}

function pegar(ip) {
    let registro = porIp.get(ip);

    if (!registro) {
        registro = {
            falhas: 0,
            primeiraFalhaEm: 0,
            bloqueadoAte: 0,
            nivel: 0,
        };

        porIp.set(ip, registro);
    }

    return registro;
}

/**
 * Checa se o IP pode tentar agora.
 * Devolve { permitido, esperarSegundos }.
 */
function checar(ip) {
    const registro = pegar(ip);
    const t = agora();

    if (registro.bloqueadoAte > t) {
        return {
            permitido: false,
            esperarSegundos: Math.ceil(
                (registro.bloqueadoAte - t) / 1000
            ),
        };
    }

    // Janela vencida: zera o contador de falhas (mas não o nível, para
    // que quem já foi bloqueado uma vez suba a escada mais rápido).
    if (
        registro.primeiraFalhaEm &&
        t - registro.primeiraFalhaEm > JANELA_MS
    ) {
        registro.falhas = 0;
        registro.primeiraFalhaEm = 0;
    }

    return { permitido: true, esperarSegundos: 0 };
}

function registrarFalha(ip) {
    const registro = pegar(ip);
    const t = agora();

    if (!registro.primeiraFalhaEm) {
        registro.primeiraFalhaEm = t;
    }

    registro.falhas += 1;

    // Contador global
    if (t - janelaGlobalEm > 60 * 1000) {
        janelaGlobalEm = t;
        falhasGlobais = 0;
    }

    falhasGlobais += 1;

    if (registro.falhas >= MAX_FALHAS) {
        const duracao =
            ESCADA_BLOQUEIO_MS[
                Math.min(registro.nivel, ESCADA_BLOQUEIO_MS.length - 1)
            ];

        registro.bloqueadoAte = t + duracao;
        registro.nivel += 1;
        registro.falhas = 0;
        registro.primeiraFalhaEm = 0;

        return {
            bloqueado: true,
            esperarSegundos: Math.ceil(duracao / 1000),
            restantes: 0,
        };
    }

    return {
        bloqueado: false,
        esperarSegundos: 0,
        restantes: MAX_FALHAS - registro.falhas,
    };
}

function registrarSucesso(ip) {
    porIp.delete(ip);
}

/**
 * Atraso artificial antes de responder. Sempre existe (mesmo no
 * sucesso) para achatar a diferença de tempo entre os caminhos, e
 * cresce quando o servidor está sob ataque.
 */
function atraso() {
    const base = 120 + Math.floor(Math.random() * 180);

    const extra =
        falhasGlobais > MAX_FALHAS_GLOBAIS_POR_MINUTO ? 1500 : 0;

    return new Promise((resolve) =>
        setTimeout(resolve, base + extra)
    );
}

// Limpeza periódica para a Map não crescer para sempre.
const timer = setInterval(() => {
    const t = agora();

    for (const [ip, registro] of porIp) {
        const inativo =
            registro.bloqueadoAte < t &&
            (!registro.primeiraFalhaEm ||
                t - registro.primeiraFalhaEm > JANELA_MS * 2);

        if (inativo) {
            porIp.delete(ip);
        }
    }
}, 5 * 60 * 1000);

if (typeof timer.unref === "function") {
    timer.unref();
}

module.exports = {
    checar,
    registrarFalha,
    registrarSucesso,
    atraso,
    MAX_FALHAS,
};
