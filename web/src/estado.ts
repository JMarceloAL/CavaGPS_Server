// web/src/estado.ts
//
// Estado compartilhado entre as telas do painel:
//   - rastreadores: a lista do usuário (/web/api/rastreadores);
//   - servidor: o que o servidor sabe de cada IMEI (/api/trackers);
//   - selecionadoId: o rastreador escolhido (vale para todas as telas,
//     como o TrackerSelectionContext do app);
//   - conexão do WebSocket.
//
// O estado é imutável: cada mudança gera um objeto novo e as telas o
// leem com useEstado(). Os acontecimentos que não são estado (uma
// posição chegando, um alerta, uma linha do terminal) passam por
// ouvir()/useOuvir():
//   "lista" | "selecao" |
//   "posicao" {imei, gps} | "movimento" {imei, moving, routeId} |
//   "evento" {imei, evento} | "comando" {imei, comando} |
//   "mensagem" (toda mensagem do WebSocket, para a tela Servidor) |
//   "terminal" (linha do console do servidor; só chega para o admin)
//
// Uma conexão WebSocket só, aberta em iniciar(). Não abra outra.

import { useEffect, useRef, useSyncExternalStore } from "react";
import { api, abrirTempoReal, type MensagemTempoReal } from "./api";
import type { Comando, ConfigPainel, DadosServidor, Gps, Rastreador } from "./tipos";

const CHAVE_SELECIONADO = "cc_selecionado";

// Com o WebSocket conectado os dados chegam sozinhos; a lista inteira
// só é conferida de tempos em tempos. Sem WebSocket, mais seguido.
const ATUALIZACAO_CONECTADO_MS = 30 * 1000;
const ATUALIZACAO_DESCONECTADO_MS = 10 * 1000;

// Várias mensagens seguidas do mesmo rastreador viram uma consulta só.
const ESPERA_ATUALIZAR_UM_MS = 1500;

export interface Estado {
    config: ConfigPainel | null;
    rastreadores: Rastreador[];
    servidor: Map<string, DadosServidor>;
    selecionadoId: string | null;
    conectado: boolean;
    erroServidor: string | null;
}

let estado: Estado = {
    config: null,
    rastreadores: [],
    servidor: new Map(),
    selecionadoId: lerSelecionado(),
    conectado: false,
    erroServidor: null,
};

const inscritos = new Set<() => void>();

function mudar(parcial: Partial<Estado>) {
    estado = { ...estado, ...parcial };
    inscritos.forEach((funcao) => funcao());
}

function inscrever(funcao: () => void) {
    inscritos.add(funcao);

    return () => {
        inscritos.delete(funcao);
    };
}

export function lerEstado(): Estado {
    return estado;
}

/** Estado atual; a tela redesenha quando ele muda. */
export function useEstado(): Estado {
    return useSyncExternalStore(inscrever, lerEstado);
}

// ------------------------------------------------------------------
// ACONTECIMENTOS
// ------------------------------------------------------------------

export type Acontecimento =
    | { tipo: "lista" }
    | { tipo: "selecao"; id: string }
    | { tipo: "posicao"; imei: string; gps: Partial<Gps> }
    | { tipo: "movimento"; imei: string; moving: boolean; routeId?: string }
    | { tipo: "evento"; imei: string; evento: { title?: string; message?: string } }
    | { tipo: "comando"; imei: string; comando: Comando }
    | { tipo: "mensagem"; mensagem: MensagemTempoReal }
    | { tipo: "terminal"; texto: string };

const ouvintes = new Set<(a: Acontecimento) => void>();

export function ouvir(funcao: (a: Acontecimento) => void) {
    ouvintes.add(funcao);

    return () => {
        ouvintes.delete(funcao);
    };
}

/** ouvir() dentro de um componente (sempre com a versão mais nova de `funcao`). */
export function useOuvir(funcao: (a: Acontecimento) => void) {
    const atual = useRef(funcao);

    atual.current = funcao;

    useEffect(() => ouvir((a) => atual.current(a)), []);
}

function anunciar(acontecimento: Acontecimento) {
    for (const funcao of ouvintes) {
        try {
            funcao(acontecimento);
        } catch (erro) {
            console.error("[painel] Erro ao tratar", acontecimento.tipo, erro);
        }
    }
}

// ------------------------------------------------------------------
// SELEÇÃO
// ------------------------------------------------------------------

function lerSelecionado() {
    try {
        return localStorage.getItem(CHAVE_SELECIONADO);
    } catch {
        return null;
    }
}

/** Rastreador selecionado (ou o primeiro da lista). */
export function selecionado(e: Estado = estado): Rastreador | null {
    return e.rastreadores.find((r) => r.id === e.selecionadoId) || e.rastreadores[0] || null;
}

export function selecionar(id: string) {
    if (estado.selecionadoId === id) {
        return;
    }

    try {
        localStorage.setItem(CHAVE_SELECIONADO, id);
    } catch {
        /* ignora */
    }

    mudar({ selecionadoId: id });
    anunciar({ tipo: "selecao", id });
}

/** O que o servidor sabe desse rastreador (null = nunca se comunicou). */
export function doServidor(rastreador: Rastreador | null | undefined, e: Estado = estado): DadosServidor | null {
    return rastreador ? e.servidor.get(rastreador.imei) || null : null;
}

export function rastreadorDoImei(imei: string, e: Estado = estado): Rastreador | null {
    return e.rastreadores.find((r) => r.imei === imei) || null;
}

// ------------------------------------------------------------------
// CARGA
// ------------------------------------------------------------------

export async function carregarRastreadores() {
    const dados = await api.get<{ rastreadores: Rastreador[] }>("/web/api/rastreadores");

    mudar({ rastreadores: dados.rastreadores });
    anunciar({ tipo: "lista" });
}

export async function atualizarServidor() {
    try {
        const lista = await api.get<DadosServidor[]>("/api/trackers");

        mudar({ servidor: new Map(lista.map((t) => [t.imei, t])), erroServidor: null });
    } catch (erro) {
        mudar({ erroServidor: (erro as Error).message });
    }
}

function trocarUm(imei: string, dados: DadosServidor) {
    const servidor = new Map(estado.servidor);

    servidor.set(imei, dados);
    mudar({ servidor });
}

async function atualizarUm(imei: string) {
    try {
        trocarUm(imei, await api.get<DadosServidor>(`/api/tracker/${imei}`));
    } catch {
        /* a próxima atualização geral resolve */
    }
}

const esperas = new Map<string, ReturnType<typeof setTimeout>>();

function agendarAtualizacao(imei: string) {
    clearTimeout(esperas.get(imei));

    esperas.set(
        imei,
        setTimeout(() => {
            esperas.delete(imei);
            atualizarUm(imei);
        }, ESPERA_ATUALIZAR_UM_MS)
    );
}

// ------------------------------------------------------------------
// TEMPO REAL (WebSocket)
// ------------------------------------------------------------------

function aoReceber(mensagem: MensagemTempoReal) {
    anunciar({ tipo: "mensagem", mensagem });

    const imei = mensagem.imei;

    if (!imei || imei === "todos") {
        return;
    }

    const atual = estado.servidor.get(imei);

    switch (mensagem.tipo) {
        case "LOCATION": {
            const { tipo: _tipo, imei: _imei, ...gps } = mensagem;

            if (atual) {
                trocarUm(imei, {
                    ...atual,
                    gps: { ...(atual.gps || {}), ...gps } as Gps,
                    online: true,
                    lastSeen: new Date().toISOString(),
                });
            }

            anunciar({ tipo: "posicao", imei, gps: gps as Partial<Gps> });
            break;
        }

        case "STATUS":
            if (atual && typeof mensagem.online === "boolean") {
                trocarUm(imei, { ...atual, online: mensagem.online });
            }
            break;

        case "MOVEMENT": {
            const moving = Boolean(mensagem.moving);
            const routeId = mensagem.routeId as string | undefined;

            if (atual) {
                trocarUm(imei, { ...atual, movement: { ...(atual.movement || {}), moving, routeId } });
            }

            anunciar({ tipo: "movimento", imei, moving, routeId });
            break;
        }

        case "EVENT":
            anunciar({ tipo: "evento", imei, evento: (mensagem.event || {}) as { title?: string; message?: string } });
            break;

        case "COMMAND":
            if (mensagem.comando) {
                anunciar({ tipo: "comando", imei, comando: mensagem.comando as Comando });
            }
            break;

        default:
            break;
    }

    // Ignição, bateria, rotas... vêm completos do servidor logo depois.
    agendarAtualizacao(imei);
}

let timerAtualizacao: ReturnType<typeof setInterval> | undefined;

function agendarAtualizacaoGeral() {
    clearInterval(timerAtualizacao);

    timerAtualizacao = setInterval(
        atualizarServidor,
        estado.conectado ? ATUALIZACAO_CONECTADO_MS : ATUALIZACAO_DESCONECTADO_MS
    );
}

let iniciado = false;

export async function iniciar() {
    if (iniciado) {
        return;
    }

    iniciado = true;

    mudar({ config: await api.get<ConfigPainel>("/web/api/config") });

    await Promise.all([carregarRastreadores(), atualizarServidor()]);

    abrirTempoReal({
        aoReceber,
        aoReceberTerminal: (texto) => anunciar({ tipo: "terminal", texto }),
        aoMudarConexao(conectado) {
            mudar({ conectado });
            agendarAtualizacaoGeral();

            // Reconectou: pode ter perdido mensagens no meio tempo.
            if (conectado) {
                atualizarServidor();
            }
        },
    });

    agendarAtualizacaoGeral();
}
