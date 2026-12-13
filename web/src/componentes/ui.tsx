// web/src/componentes/ui.tsx
//
// Peças de interface reaproveitadas pelas telas: modal, confirmação
// (confirmar() devolve uma Promise, dá para chamar de qualquer lugar),
// avisos rápidos (avisar(), também fora de componentes) e o relógio que
// faz o "há X min" envelhecer sozinho.

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icone, type NomeIcone } from "../icones";

// ------------------------------------------------------------------
// MODAL
// ------------------------------------------------------------------

interface PropsModal {
    titulo: string;
    largura?: number;
    /** Fecha com Esc, clique fora ou no X (padrão: sim). */
    fechavel?: boolean;
    aoFechar: () => void;
    children: ReactNode;
}

export function Modal({ titulo, largura = 440, fechavel = true, aoFechar, children }: PropsModal) {
    const caixa = useRef<HTMLDivElement>(null);
    const fechar = useRef(aoFechar);

    fechar.current = aoFechar;

    useEffect(() => {
        const focoAnterior = document.activeElement as HTMLElement | null;

        function teclado(evento: KeyboardEvent) {
            if (evento.key === "Escape" && fechavel) {
                fechar.current();
            }
        }

        document.addEventListener("keydown", teclado);

        // Foco no primeiro campo (ou no próprio modal).
        requestAnimationFrame(() => {
            const alvo = caixa.current?.querySelector<HTMLElement>("input:not([readonly]), select, button:not([data-fechar])");

            (alvo || caixa.current)?.focus();
        });

        return () => {
            document.removeEventListener("keydown", teclado);
            focoAnterior?.focus?.();
        };
    }, [fechavel]);

    return createPortal(
        <div
            className="modal-fundo"
            role="presentation"
            onMouseDown={(evento) => {
                if (evento.target === evento.currentTarget && fechavel) aoFechar();
            }}
        >
            <div ref={caixa} className="modal cartao" role="dialog" aria-modal="true" aria-label={titulo} tabIndex={-1} style={{ maxWidth: largura }}>
                <div className="modal-topo">
                    <h2>{titulo}</h2>
                    {fechavel && (
                        <button className="botao-icone" type="button" data-fechar aria-label="Fechar" onClick={aoFechar}>
                            <Icone nome="fechar" />
                        </button>
                    )}
                </div>
                <div className="modal-corpo">{children}</div>
            </div>
        </div>,
        document.body
    );
}

// ------------------------------------------------------------------
// LOJINHA (lista observável usada por avisos e confirmações)
// ------------------------------------------------------------------

function criarLista<T>() {
    let itens: T[] = [];
    const inscritos = new Set<() => void>();

    const avisarTodos = () => inscritos.forEach((f) => f());

    return {
        incluir(item: T) {
            itens = [...itens, item];
            avisarTodos();
        },
        tirar(filtro: (item: T) => boolean) {
            itens = itens.filter((item) => !filtro(item));
            avisarTodos();
        },
        usar() {
            return useSyncExternalStore(
                (f) => {
                    inscritos.add(f);
                    return () => {
                        inscritos.delete(f);
                    };
                },
                () => itens
            );
        },
    };
}

let proximoId = 1;

// ------------------------------------------------------------------
// CONFIRMAÇÃO
// ------------------------------------------------------------------

interface OpcoesConfirmar {
    titulo: string;
    mensagem: string;
    confirmar?: string;
    perigo?: boolean;
}

const confirmacoes = criarLista<OpcoesConfirmar & { id: number; responder: (sim: boolean) => void }>();

/** Pergunta sim/não. Resolve true se confirmou. */
export function confirmar(opcoes: OpcoesConfirmar): Promise<boolean> {
    return new Promise((resolve) => {
        const id = proximoId++;

        confirmacoes.incluir({
            ...opcoes,
            id,
            responder(sim) {
                confirmacoes.tirar((c) => c.id === id);
                resolve(sim);
            },
        });
    });
}

function Confirmacoes() {
    const lista = confirmacoes.usar();

    return (
        <>
            {lista.map((c) => (
                <Modal key={c.id} titulo={c.titulo} largura={400} aoFechar={() => c.responder(false)}>
                    <div>
                        <p className="muted">{c.mensagem}</p>
                        <div className="modal-acoes">
                            <button className="botao secundario" type="button" onClick={() => c.responder(false)}>Cancelar</button>
                            <button className={`botao ${c.perigo ? "perigo" : ""}`} type="button" onClick={() => c.responder(true)}>
                                {c.confirmar || "Confirmar"}
                            </button>
                        </div>
                    </div>
                </Modal>
            ))}
        </>
    );
}

// ------------------------------------------------------------------
// AVISOS RÁPIDOS
// ------------------------------------------------------------------

type TomAviso = "ok" | "erro" | "alerta" | "info";

interface Aviso {
    id: number;
    texto: string;
    tom: TomAviso;
    titulo?: string;
}

const avisos = criarLista<Aviso>();

const ICONE_AVISO: Record<TomAviso, NomeIcone> = { ok: "ok", erro: "atencao", alerta: "vigilante", info: "info" };

/** Aviso no canto da tela. duracaoMs 0 = só some no X. */
export function avisar(
    texto: string,
    { tom = "info", titulo, duracaoMs = 4000 }: { tom?: TomAviso; titulo?: string; duracaoMs?: number } = {}
) {
    const id = proximoId++;

    avisos.incluir({ id, texto, tom, titulo });

    if (duracaoMs > 0) {
        setTimeout(() => avisos.tirar((a) => a.id === id), duracaoMs);
    }
}

function Avisos() {
    const lista = avisos.usar();

    if (lista.length === 0) return null;

    return createPortal(
        <div className="avisos" aria-live="polite">
            {lista.map((aviso) => (
                <div key={aviso.id} className={`aviso-rapido tom-${aviso.tom}`} role="status">
                    <Icone nome={ICONE_AVISO[aviso.tom] || "info"} />
                    <div>
                        {aviso.titulo && <strong>{aviso.titulo}</strong>}
                        <span>{aviso.texto}</span>
                    </div>
                    <button className="botao-icone" type="button" aria-label="Fechar" onClick={() => avisos.tirar((a) => a.id === aviso.id)}>
                        <Icone nome="fechar" classe="pequeno" />
                    </button>
                </div>
            ))}
        </div>,
        document.body
    );
}

/** Confirmações e avisos: pôr uma vez na raiz do painel. */
export function CamadaDeAvisos() {
    return (
        <>
            <Confirmacoes />
            <Avisos />
        </>
    );
}

// ------------------------------------------------------------------
// RELÓGIO
// ------------------------------------------------------------------

/** Redesenha a tela a cada `ms` enquanto `ligado` (o "há X min" envelhece). */
export function useRelogio(ms: number, ligado = true) {
    const [, setTique] = useState(0);

    useEffect(() => {
        if (!ligado) return;

        const timer = setInterval(() => setTique((t) => t + 1), ms);

        return () => clearInterval(timer);
    }, [ms, ligado]);
}

/** Interruptor liga/desliga (Switch do app). */
export function Interruptor({ ligado, aoMudar, rotulo, desabilitado = false }: { ligado: boolean; aoMudar: (v: boolean) => void; rotulo: string; desabilitado?: boolean }) {
    return (
        <button type="button" role="switch" aria-checked={ligado} aria-label={rotulo} disabled={desabilitado} className={`chave-liga ${ligado ? "ligada" : ""}`} onClick={() => aoMudar(!ligado)}>
            <span />
        </button>
    );
}

/** Selo de status (verde, laranja, vermelho, cinza). */
export function SeloTom({ tom, children, titulo }: { tom: string; children: ReactNode; titulo?: string }) {
    return (
        <span className={`selo tom-${tom}`} title={titulo}>
            {children}
        </span>
    );
}
