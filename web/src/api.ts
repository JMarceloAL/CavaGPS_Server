// web/src/api.ts
//
// Conversa com o servidor: /api, /web/api e /admin/api com o token de
// sessão (Authorization: Bearer, ver sessao.ts) e o WebSocket /ws.

import { cabecalho, sair, token } from "./sessao";

const TIMEOUT_MS = 15000;

export class ErroApi extends Error {
    status: number;

    constructor(mensagem: string, status: number) {
        super(mensagem);
        this.status = status;
    }
}

interface OpcoesPedido {
    /** false quando 401 quer dizer outra coisa (ex.: senha errada). */
    sairSe401?: boolean;
    cabecalhos?: Record<string, string>;
}

/**
 * Faz o pedido e devolve o JSON. O corpo vai como JSON, ou como está se
 * for um Blob (ex.: a foto do perfil, com o tipo da imagem). Sessão
 * vencida (401) volta para o login; outros erros viram ErroApi com a
 * mensagem do servidor.
 * `sairSe401: false` é para pedidos em que 401 quer dizer outra coisa
 * (ex.: senha errada ao liberar os comandos), não sessão vencida.
 */
export async function pedir<T = unknown>(
    metodo: string,
    rota: string,
    corpo?: unknown,
    { sairSe401 = true, cabecalhos = {} }: OpcoesPedido = {}
): Promise<T> {
    const controle = new AbortController();
    const prazo = setTimeout(() => controle.abort(), TIMEOUT_MS);
    const bruto = corpo instanceof Blob;

    let resposta: Response;

    try {
        resposta = await fetch(rota, {
            method: metodo,
            cache: "no-store",
            credentials: "same-origin",
            headers: {
                ...cabecalho(),
                ...(corpo === undefined ? {} : { "Content-Type": bruto ? corpo.type : "application/json" }),
                ...cabecalhos,
            },
            body: corpo === undefined ? undefined : bruto ? corpo : JSON.stringify(corpo),
            signal: controle.signal,
        });
    } catch (erro) {
        throw new ErroApi(
            (erro as Error).name === "AbortError"
                ? "O servidor demorou para responder."
                : "Sem conexão com o servidor.",
            0
        );
    } finally {
        clearTimeout(prazo);
    }

    let dados: { error?: string; erro?: string } | null = null;

    try {
        dados = await resposta.json();
    } catch {
        dados = null;
    }

    if (resposta.status === 401 && sairSe401) {
        sair();
        throw new ErroApi("Sessão expirada.", 401);
    }

    if (!resposta.ok) {
        throw new ErroApi(
            dados?.error || dados?.erro || `Erro ${resposta.status} do servidor.`,
            resposta.status
        );
    }

    return dados as T;
}

export const api = {
    get: <T = unknown>(rota: string) => pedir<T>("GET", rota),
    post: <T = unknown>(rota: string, corpo?: unknown) => pedir<T>("POST", rota, corpo ?? {}),
    put: <T = unknown>(rota: string, corpo?: unknown) => pedir<T>("PUT", rota, corpo),
    del: <T = unknown>(rota: string) => pedir<T>("DELETE", rota),
};

// ------------------------------------------------------------------
// WEBSOCKET
// ------------------------------------------------------------------
//
// Uma conexão só, sem filtro de IMEI: o servidor já manda apenas os
// rastreadores da lista do usuário (perfil "usuario"). Reconecta com
// espera crescente (1 s, 2 s, 4 s... até 30 s), como o RealtimeSocket
// do app.

const RECONEXAO_MIN_MS = 1000;
const RECONEXAO_MAX_MS = 30000;

export interface MensagemTempoReal {
    tipo: string;
    imei?: string;
    [campo: string]: unknown;
}

interface OuvintesTempoReal {
    aoReceber: (mensagem: MensagemTempoReal) => void;
    aoMudarConexao: (conectado: boolean) => void;
    aoReceberTerminal?: (texto: string) => void;
}

export function abrirTempoReal({ aoReceber, aoMudarConexao, aoReceberTerminal }: OuvintesTempoReal) {
    let socket: WebSocket | null = null;
    let espera = RECONEXAO_MIN_MS;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let fechado = false;

    function conectar() {
        if (fechado) {
            return;
        }

        const protocolo = location.protocol === "https:" ? "wss" : "ws";
        const url = `${protocolo}://${location.host}/ws?token=${encodeURIComponent(token())}`;

        try {
            socket = new WebSocket(url);
        } catch {
            agendar();
            return;
        }

        socket.onopen = () => {
            espera = RECONEXAO_MIN_MS;
            aoMudarConexao(true);
        };

        socket.onmessage = (evento) => {
            let mensagem: MensagemTempoReal | null;

            try {
                mensagem = JSON.parse(evento.data);
            } catch {
                return;
            }

            // Linhas do terminal do servidor: só a tela Servidor usa.
            if (mensagem?.tipo === "TERMINAL") {
                aoReceberTerminal?.(String(mensagem.data ?? ""));
            } else if (mensagem?.tipo) {
                aoReceber(mensagem);
            }
        };

        socket.onclose = () => {
            socket = null;
            aoMudarConexao(false);
            agendar();
        };
    }

    function agendar() {
        if (fechado || timer) {
            return;
        }

        timer = setTimeout(() => {
            timer = null;
            conectar();
        }, espera);

        espera = Math.min(espera * 2, RECONEXAO_MAX_MS);
    }

    conectar();

    return {
        fechar() {
            fechado = true;

            if (timer) clearTimeout(timer);

            socket?.close();
        },
    };
}
