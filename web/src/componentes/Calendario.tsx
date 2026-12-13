// web/src/componentes/Calendario.tsx
//
// Calendário de um mês para escolher o dia (DayCalendarModal do app),
// aberto como painel logo abaixo do botão do dia. Marca os dias que têm
// dados no servidor (`carregarMarcas`, um mês por vez) e só deixa
// escolher entre `minimo` e `maximo` ("AAAA-MM-DD").

import { useEffect, useRef, useState } from "react";
import { hoje, primeiraMaiuscula } from "../dias";
import { Icone } from "../icones";

const SEMANA = ["D", "S", "T", "Q", "Q", "S", "S"];

interface PropsCalendario {
    selecionado: string;
    minimo: string;
    maximo: string;
    carregarMarcas: (mes: string) => Promise<string[]>;
    aoEscolher: (dia: string) => void;
    aoFechar: () => void;
}

/** "2026-10" -> "Outubro de 2026" */
function nomeDoMes(mes: string) {
    return primeiraMaiuscula(new Date(`${mes}-15T12:00:00Z`).toLocaleDateString("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" }));
}

function somarMeses(mes: string, n: number) {
    const [ano, m] = mes.split("-").map(Number);
    const data = new Date(Date.UTC(ano, m - 1 + n, 15));

    return data.toISOString().slice(0, 7);
}

export function Calendario({ selecionado, minimo, maximo, carregarMarcas, aoEscolher, aoFechar }: PropsCalendario) {
    const [mes, setMes] = useState(selecionado.slice(0, 7));
    const [marcas, setMarcas] = useState<Set<string>>(new Set());
    const [carregando, setCarregando] = useState(false);
    const painel = useRef<HTMLDivElement>(null);
    const fechar = useRef(aoFechar);

    fechar.current = aoFechar;

    // Fecha com Esc ou clique fora.
    useEffect(() => {
        function tecla(evento: KeyboardEvent) {
            if (evento.key === "Escape") fechar.current();
        }

        function clique(evento: MouseEvent) {
            const alvo = evento.target as HTMLElement;

            if (painel.current && !painel.current.contains(alvo) && !alvo.closest("[data-abre-calendario]")) {
                fechar.current();
            }
        }

        document.addEventListener("keydown", tecla);
        document.addEventListener("mousedown", clique);

        return () => {
            document.removeEventListener("keydown", tecla);
            document.removeEventListener("mousedown", clique);
        };
    }, []);

    useEffect(() => {
        let vivo = true;

        setCarregando(true);
        carregarMarcas(mes)
            .then((dias) => vivo && setMarcas(new Set(dias)))
            .catch(() => vivo && setMarcas(new Set()))
            .finally(() => vivo && setCarregando(false));

        return () => {
            vivo = false;
        };
    }, [mes, carregarMarcas]);

    const [ano, m] = mes.split("-").map(Number);
    const primeiroDaSemana = new Date(Date.UTC(ano, m - 1, 1)).getUTCDay();
    const diasNoMes = new Date(Date.UTC(ano, m, 0)).getUTCDate();
    const diaDeHoje = hoje();

    const celulas: (string | null)[] = [
        ...Array(primeiroDaSemana).fill(null),
        ...Array.from({ length: diasNoMes }, (_, i) => `${mes}-${String(i + 1).padStart(2, "0")}`),
    ];

    return (
        <div ref={painel} className="calendario cartao" role="dialog" aria-label="Escolher o dia">
            <div className="calendario-topo">
                <button className="botao-icone" type="button" aria-label="Mês anterior" disabled={mes <= minimo.slice(0, 7)} onClick={() => setMes(somarMeses(mes, -1))}>
                    <Icone nome="esquerda" />
                </button>
                <b className="calendario-mes">{nomeDoMes(mes)}</b>
                <button className="botao-icone" type="button" aria-label="Próximo mês" disabled={mes >= maximo.slice(0, 7)} onClick={() => setMes(somarMeses(mes, 1))}>
                    <Icone nome="direita" />
                </button>
            </div>

            <div className="calendario-grade">
                {SEMANA.map((d, i) => <span key={i} className="calendario-semana">{d}</span>)}
                {celulas.map((dia, i) =>
                    dia === null ? (
                        <span key={`v${i}`} />
                    ) : (
                        <button
                            key={dia}
                            type="button"
                            className={[
                                "calendario-dia",
                                dia === selecionado ? "selecionado" : "",
                                dia === diaDeHoje ? "hoje" : "",
                                marcas.has(dia) ? "com-dados" : "",
                            ].join(" ")}
                            disabled={dia < minimo || dia > maximo}
                            onClick={() => aoEscolher(dia)}
                        >
                            {Number(dia.slice(8))}
                        </button>
                    )
                )}
            </div>

            <p className="calendario-legenda muted">
                <span className="calendario-ponto" /> {carregando ? "Procurando dias com dados…" : "Dia com registro no servidor"}
            </p>
        </div>
    );
}
