// web/src/telas/Relatorios.tsx
//
// Tela Relatórios (src/screens/Reports do app), em layout de painel web:
//   - topo: rastreador, exportar CSV, imprimir/PDF e o período (7 dias,
//     30 dias, este mês, mês passado, este ano, 12 meses ou de/até; o
//     servidor guarda 366 dias);
//   - indicadores do período, com a variação sobre o período anterior;
//   - à esquerda, Por dia / Viagens / Paradas em tabelas;
//   - à direita, médias e destaques, custo estimado de combustível,
//     horários de uso (períodos do dia e dias da semana) e alertas por tipo.
// Clicar numa viagem ou num local de parada abre o mapa num modal (no app
// isso abre a tela Mapa).
//
// Dados (as mesmas rotas do app):
//   GET /api/tracker/:imei/report?from=&to=      relatório do período
//   GET /api/tracker/:imei/history/routes/:id    uma rota com todos os pontos
//
// O PDF é a impressão do navegador ("Salvar como PDF"): só o bloco
// .relatorio-impressao aparece no papel (ver relatorios.css).
//
// Carregada sob demanda (React.lazy no App.tsx), por causa do mapa.

import type { LngLatLike } from "maplibre-gl";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import { avisar, Modal } from "../componentes/ui";
import { hoje } from "../dias";
import { doServidor, selecionado, selecionar, useEstado } from "../estado";
import { Icone, type NomeIcone } from "../icones";
import { corPrimaria, criarMapa, maplibregl, temPosicao, ZOOM_RASTREADOR, type Ponto } from "../mapa/base";
import {
    DIAS_DA_SEMANA,
    MAX_DIAS_PERIODO,
    PERIODOS,
    dataHora,
    decimal,
    diaCurto,
    diaDaSemana,
    diasNoIntervalo,
    dinheiro,
    duracao,
    estimarCombustivel,
    hora,
    intervaloDoPeriodo,
    km,
    lerCombustivel,
    lerDecimal,
    montarCsv,
    nomeDoArquivo,
    primeiroDiaGuardado,
    rotuloAlerta,
    salvarCombustivel,
    variacao,
    type ChavePeriodo,
    type Combustivel,
    type Intervalo,
    type Relatorio,
    type RotaDoRelatorio,
    type TotaisDoRelatorio,
} from "../relatorio";
import { aparenciaEvento } from "../status";
import type { Gps, Tom } from "../tipos";

import "../estilos/relatorios.css";

// Lista de viagens: mostra aos poucos.
const VIAGENS_POR_PAGINA = 50;

// Voltou para a tela depois disso e o período inclui hoje: busca de novo.
const RECARREGAR_APOS_MS = 5 * 60 * 1000;

type Aba = "dias" | "viagens" | "paradas";

/** O que o modal do mapa mostra: o traçado de uma viagem ou um local. */
interface AlvoMapa {
    titulo: string;
    detalhe: string;
    pontos?: Ponto[];
    local?: Ponto;
}

function googleMaps(latitude: number, longitude: number) {
    return `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
}

/** Cor de uma variável do tema (as camadas do mapa não leem CSS). */
function corDoTema(variavel: string, padrao: string) {
    return getComputedStyle(document.documentElement).getPropertyValue(variavel).trim() || padrao;
}

/** Largura de uma barra (mínimo visível de 3% quando há valor). */
function largura(valor: number, maximo: number) {
    return `${valor > 0 ? Math.max(3, (valor / Math.max(maximo, 0.0001)) * 100) : 0}%`;
}

function plural(n: number, um: string, varios: string) {
    return `${n} ${n === 1 ? um : varios}`;
}

// ------------------------------------------------------------------
// MAPA (modal)
// ------------------------------------------------------------------

function MapaModal({ alvo, aoFechar }: { alvo: AlvoMapa; aoFechar: () => void }) {
    const area = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!area.current) return;

        const { mapa, destruir } = criarMapa(area.current);
        const pontos = alvo.pontos || [];
        let marcador: maplibregl.Marker | null = null;
        let enquadrado = false;

        // A cada estilo novo (inclusive ao trocar o tema) as camadas voltam.
        function desenhar() {
            if (pontos.length > 1 && !mapa.getSource("rota")) {
                mapa.addSource("rota", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: pontos } } });
                mapa.addSource("extremos", {
                    type: "geojson",
                    data: {
                        type: "FeatureCollection",
                        features: [
                            { type: "Feature", properties: { cor: corDoTema("--ok", "#2E8B57") }, geometry: { type: "Point", coordinates: pontos[0] } },
                            { type: "Feature", properties: { cor: corDoTema("--danger", "#C0392B") }, geometry: { type: "Point", coordinates: pontos[pontos.length - 1] } },
                        ],
                    },
                });
                mapa.addLayer({ id: "rota-linha", type: "line", source: "rota", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": corPrimaria(), "line-width": 5, "line-opacity": 0.95 } });
                mapa.addLayer({ id: "extremos-ponto", type: "circle", source: "extremos", paint: { "circle-radius": 7, "circle-color": ["get", "cor"], "circle-stroke-width": 2, "circle-stroke-color": "#FFFFFF" } });
            }

            if (enquadrado) return;

            enquadrado = true;

            if (alvo.local) {
                marcador = new maplibregl.Marker({ color: corPrimaria() }).setLngLat(alvo.local as LngLatLike).addTo(mapa);
                mapa.jumpTo({ center: alvo.local, zoom: ZOOM_RASTREADOR });
            } else if (pontos.length) {
                const limites = new maplibregl.LngLatBounds(pontos[0], pontos[0]);

                pontos.forEach((p) => limites.extend(p));
                mapa.fitBounds(limites, { padding: 50, maxZoom: ZOOM_RASTREADOR, duration: 0 });
            }
        }

        mapa.on("style.load", desenhar);

        return () => {
            marcador?.remove();
            destruir();
        };
    }, [alvo]);

    const ponto = alvo.local || alvo.pontos?.[0];

    return (
        <Modal titulo={alvo.titulo} largura={960} aoFechar={aoFechar}>
            <p className="muted relatorio-mapa-detalhe">{alvo.detalhe}</p>
            {/* className fixo: o MapLibre põe classes próprias neste elemento. */}
            <div ref={area} className="mapa relatorio-mapa" />
            <div className="relatorio-mapa-rodape">
                {alvo.pontos && alvo.pontos.length > 1 && (
                    <span className="relatorio-legenda">
                        <i className="bola inicio" /> Início <i className="bola fim" /> Fim
                    </span>
                )}
                <span className="espaco" />
                {ponto && (
                    <a className="botao secundario compacto" href={googleMaps(ponto[1], ponto[0])} target="_blank" rel="noopener">
                        <Icone nome="externo" classe="pequeno" /> Abrir no Google Maps
                    </a>
                )}
            </div>
        </Modal>
    );
}

// ------------------------------------------------------------------
// COMBUSTÍVEL (FuelSettingsModal do app)
// ------------------------------------------------------------------

function CombustivelModal({ atual, aoFechar, aoSalvar }: { atual: Combustivel | null; aoFechar: () => void; aoSalvar: (c: Combustivel | null) => void }) {
    const [kmPorLitro, setKmPorLitro] = useState(atual ? decimal(atual.kmPorLitro) : "");
    const [preco, setPreco] = useState(atual ? decimal(atual.precoLitro) : "");
    const [erro, setErro] = useState<string | null>(null);

    function salvar(evento: FormEvent) {
        evento.preventDefault();

        const combustivel = { kmPorLitro: lerDecimal(kmPorLitro), precoLitro: lerDecimal(preco) };

        if (!(combustivel.kmPorLitro > 0) || !(combustivel.precoLitro > 0)) {
            setErro("Informe o consumo (km por litro) e o preço do litro, maiores que zero.");
            return;
        }

        aoSalvar(combustivel);
    }

    return (
        <Modal titulo="Custo estimado" largura={420} aoFechar={aoFechar}>
            <form onSubmit={salvar}>
                <p className="muted relatorio-modal-texto">Consumo do veículo e preço do combustível, para estimar o gasto do período. Fica salvo neste navegador, para este rastreador.</p>
                <label className="campo">
                    <span>Consumo (km por litro)</span>
                    <input inputMode="decimal" placeholder="ex.: 12,5" value={kmPorLitro} onChange={(e) => setKmPorLitro(e.target.value)} />
                </label>
                <label className="campo">
                    <span>Preço do litro (R$)</span>
                    <input inputMode="decimal" placeholder="ex.: 6,29" value={preco} onChange={(e) => setPreco(e.target.value)} />
                </label>
                {erro && <p className="aviso erro">{erro}</p>}
                <div className="modal-acoes">
                    {atual && (
                        <button className="botao secundario" type="button" onClick={() => aoSalvar(null)}>Limpar</button>
                    )}
                    <span className="espaco" />
                    <button className="botao secundario" type="button" onClick={aoFechar}>Cancelar</button>
                    <button className="botao" type="submit">Salvar</button>
                </div>
            </form>
        </Modal>
    );
}

// ------------------------------------------------------------------
// IMPRESSÃO / PDF (buildReportPdfHtml do app)
// ------------------------------------------------------------------

function Impressao({ relatorio, nome, combustivel, anterior }: { relatorio: Relatorio; nome: string; combustivel: Combustivel | null; anterior: Relatorio["previous"] }) {
    const t = relatorio.totals;
    const p = anterior?.totals;
    const estimativa = estimarCombustivel(t.distanceKm, combustivel);
    const maior = relatorio.highlights?.longestRoute;

    const cartao = (valor: string, rotulo: string, comparacao?: string | null) => (
        <div className="impressao-cartao">
            <b>{valor}</b>
            <span>{rotulo}{comparacao ? ` · ${comparacao}` : ""}</span>
        </div>
    );

    return (
        <div className="relatorio-impressao">
            <h1>Relatório: {nome}</h1>
            <p className="impressao-sub">
                Período: {diaCurto(relatorio.from, true)} a {diaCurto(relatorio.to, true)}
                {anterior && ` · comparado com ${diaCurto(anterior.from, true)} a ${diaCurto(anterior.to, true)}`}
                {` · ${plural(t.activeDays, "dia com uso", "dias com uso")}`}
            </p>

            <div className="impressao-cartoes">
                {cartao(km(t.distanceKm), "Distância", variacao(t.distanceKm, p?.distanceKm))}
                {cartao(duracao(t.movingSeconds), "Em movimento", variacao(t.movingSeconds, p?.movingSeconds))}
                {cartao(`${t.maxSpeed} km/h`, "Velocidade máxima")}
                {cartao(String(t.routes), "Rotas", variacao(t.routes, p?.routes))}
                {t.events !== undefined && cartao(String(t.events), "Alertas", variacao(t.events, p?.events))}
            </div>

            {relatorio.averages && (
                <>
                    <h2>Médias e destaques</h2>
                    <div className="impressao-cartoes">
                        {cartao(km(relatorio.averages.kmPerActiveDay), "por dia de uso")}
                        {cartao(`${relatorio.averages.avgSpeedKmh.toFixed(0)} km/h`, "velocidade média")}
                        {cartao(km(relatorio.averages.avgRouteKm), "por rota")}
                        {cartao(duracao(relatorio.averages.avgRouteSeconds), "duração média da rota")}
                    </div>
                    {maior && <p>Maior rota: {km(maior.distanceKm)} em {dataHora(maior.startedAt)} ({duracao(maior.durationSeconds)})</p>}
                </>
            )}

            {estimativa && combustivel && (
                <>
                    <h2>Custo estimado</h2>
                    <p>
                        {km(t.distanceKm)} ÷ {decimal(combustivel.kmPorLitro)} km/l = {decimal(estimativa.litros, 1)} litros × {dinheiro(combustivel.precoLitro)} = <b>{dinheiro(estimativa.custo)}</b>
                    </p>
                </>
            )}

            {relatorio.dayParts && relatorio.weekdays && (
                <>
                    <h2>Horários de uso</h2>
                    <div className="impressao-lado-a-lado">
                        <table>
                            <thead><tr><th>Período do dia</th><th>Distância</th><th>Em movimento</th><th>Rotas</th></tr></thead>
                            <tbody>
                                {relatorio.dayParts.map((d) => (
                                    <tr key={d.key}><td>{d.label}</td><td>{km(d.distanceKm)}</td><td>{duracao(d.movingSeconds)}</td><td>{d.routes}</td></tr>
                                ))}
                            </tbody>
                        </table>
                        <table>
                            <thead><tr><th>Dia da semana</th><th>Distância</th><th>Em movimento</th><th>Rotas</th></tr></thead>
                            <tbody>
                                {relatorio.weekdays.map((d) => (
                                    <tr key={d.weekday}><td>{DIAS_DA_SEMANA[d.weekday]}</td><td>{km(d.distanceKm)}</td><td>{duracao(d.movingSeconds)}</td><td>{d.routes}</td></tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}

            {relatorio.events && (
                <>
                    <h2>Alertas ({relatorio.events.total})</h2>
                    {relatorio.events.byType.length ? (
                        <table>
                            <thead><tr><th>Tipo</th><th>Quantidade</th></tr></thead>
                            <tbody>
                                {relatorio.events.byType.map((a) => <tr key={a.type}><td>{rotuloAlerta(a.type, a.title)}</td><td>{a.count}</td></tr>)}
                            </tbody>
                        </table>
                    ) : (
                        <p>Nenhum alerta no período.</p>
                    )}
                </>
            )}

            {relatorio.stops && (
                <>
                    <h2>Paradas</h2>
                    <p>{plural(relatorio.stops.count, "parada", "paradas")} · {duracao(relatorio.stops.stoppedSeconds)} parado</p>
                    {relatorio.stops.places.length > 0 && (
                        <table>
                            <thead><tr><th>Local</th><th>Coordenadas</th><th>Vezes</th><th>Tempo parado</th></tr></thead>
                            <tbody>
                                {relatorio.stops.places.map((l, i) => (
                                    <tr key={`${l.latitude},${l.longitude}`}>
                                        <td>Local {i + 1}</td><td>{l.latitude.toFixed(5)}, {l.longitude.toFixed(5)}</td><td>{l.count}</td><td>{duracao(l.stoppedSeconds)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </>
            )}

            <h2>Por dia</h2>
            <table>
                <thead><tr><th>Dia</th><th>Distância</th><th>Em movimento</th><th>Vel. máxima</th><th>Rotas</th><th>Saída – chegada</th><th>Alertas</th></tr></thead>
                <tbody>
                    {relatorio.days.map((d) => (
                        <tr key={d.date} className={d.routes === 0 ? "sem-uso" : ""}>
                            <td>{diaCurto(d.date, true)} ({diaDaSemana(d.date)})</td>
                            <td>{km(d.distanceKm)}</td>
                            <td>{duracao(d.movingSeconds)}</td>
                            <td>{d.maxSpeed} km/h</td>
                            <td>{d.routes}</td>
                            <td>{hora(d.firstDepartureAt)} – {hora(d.lastArrivalAt)}</td>
                            <td>{d.events ?? ""}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export default function Relatorios({ visivel }: { visivel: boolean }) {
    const e = useEstado();
    const rastreador = selecionado(e);
    const conhecido = Boolean(doServidor(rastreador, e));
    const imei = rastreador?.imei ?? null;

    const [periodo, setPeriodo] = useState<ChavePeriodo>("7d");
    const [personalizado, setPersonalizado] = useState<Intervalo | null>(null);
    const [editando, setEditando] = useState(false);
    const [rascunho, setRascunho] = useState<Intervalo>(() => intervaloDoPeriodo("7d", null));
    const [erroPeriodo, setErroPeriodo] = useState<string | null>(null);

    const [relatorio, setRelatorio] = useState<Relatorio | null>(null);
    const [carregando, setCarregando] = useState(false);
    const [erro, setErro] = useState<string | null>(null);
    const [recarga, setRecarga] = useState(0);
    const carregadoEm = useRef(0);

    const [aba, setAba] = useState<Aba>("dias");
    const [visiveis, setVisiveis] = useState(VIAGENS_POR_PAGINA);
    const [abrindoRota, setAbrindoRota] = useState<string | null>(null);
    const [alvoMapa, setAlvoMapa] = useState<AlvoMapa | null>(null);

    const [combustivel, setCombustivel] = useState<Combustivel | null>(null);
    const [editandoCombustivel, setEditandoCombustivel] = useState(false);

    const diaDeHoje = hoje();
    const primeiroDia = primeiroDiaGuardado();
    const intervalo = intervaloDoPeriodo(periodo, personalizado);

    // --------------------------------------------------------------
    // CARGA
    // --------------------------------------------------------------

    useEffect(() => {
        setRelatorio(null);
        setErro(null);
        setCombustivel(rastreador ? lerCombustivel(rastreador.id) : null);
    }, [imei, rastreador?.id]);

    // Consumo editado em Configurações (ou aqui mesmo): relê.
    useEffect(() => {
        if (!rastreador) return;

        const id = rastreador.id;
        const reler = () => setCombustivel(lerCombustivel(id));

        window.addEventListener("cc-combustivel", reler);

        return () => window.removeEventListener("cc-combustivel", reler);
    }, [rastreador?.id]);

    useEffect(() => {
        if (!imei || !conhecido) {
            setCarregando(false);
            return;
        }

        let vivo = true;

        setCarregando(true);
        setErro(null);

        api.get<Relatorio>(`/api/tracker/${imei}/report?from=${intervalo.from}&to=${intervalo.to}`)
            .then((resposta) => {
                if (!vivo) return;

                setRelatorio(resposta);
                setVisiveis(VIAGENS_POR_PAGINA);
                carregadoEm.current = Date.now();
            })
            .catch((falha: Error) => {
                if (!vivo) return;

                setRelatorio(null);
                setErro(falha.message || "Não foi possível gerar o relatório.");
            })
            .finally(() => vivo && setCarregando(false));

        return () => {
            vivo = false;
        };
    }, [imei, conhecido, intervalo.from, intervalo.to, recarga]);

    // A tela continua montada quando escondida: ao voltar, se o período
    // inclui hoje e os dados já têm alguns minutos, busca de novo.
    useEffect(() => {
        if (visivel && intervalo.to === diaDeHoje && carregadoEm.current && Date.now() - carregadoEm.current > RECARREGAR_APOS_MS) {
            setRecarga((r) => r + 1);
        }
    }, [visivel]);

    // --------------------------------------------------------------
    // PERÍODO
    // --------------------------------------------------------------

    function escolherPeriodo(chave: ChavePeriodo) {
        setErroPeriodo(null);

        if (chave === "personalizado") {
            setRascunho(intervalo);
            setEditando(true);
            return;
        }

        setEditando(false);
        setPeriodo(chave);
    }

    function aplicarPersonalizado(evento: FormEvent) {
        evento.preventDefault();

        const { from, to } = rascunho;

        if (!from || !to) return setErroPeriodo("Escolha as duas datas.");
        if (from > to) return setErroPeriodo("A data inicial vem depois da final.");
        if (from < primeiroDia || to > diaDeHoje) return setErroPeriodo(`O servidor guarda de ${diaCurto(primeiroDia, true)} até hoje.`);
        if (diasNoIntervalo(rascunho) > MAX_DIAS_PERIODO) return setErroPeriodo(`Escolha no máximo ${MAX_DIAS_PERIODO} dias.`);

        setErroPeriodo(null);
        setPersonalizado({ from, to });
        setPeriodo("personalizado");
        setEditando(false);
    }

    // --------------------------------------------------------------
    // MAPA
    // --------------------------------------------------------------

    async function abrirRota(rota: RotaDoRelatorio) {
        if (!imei || abrindoRota) return;

        setAbrindoRota(rota.id);

        try {
            const detalhe = await api.get<{ points: Gps[] }>(`/api/tracker/${imei}/history/routes/${encodeURIComponent(rota.id)}`);
            const pontos = (detalhe.points || []).filter(temPosicao).map((p): Ponto => [p.longitude, p.latitude]);

            if (!pontos.length) {
                avisar("Não foi possível carregar os pontos desta rota do servidor.", { tom: "erro", titulo: "Rota indisponível" });
                return;
            }

            setAlvoMapa({
                titulo: `Viagem de ${dataHora(rota.startedAt)}`,
                detalhe: `${km(rota.distanceKm)} · ${duracao(rota.durationSeconds)} · até ${hora(rota.finishedAt)} · máx ${rota.maxSpeed} km/h`,
                pontos,
            });
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Rota indisponível" });
        } finally {
            setAbrindoRota(null);
        }
    }

    function abrirLocal(titulo: string, detalhe: string, latitude: number, longitude: number) {
        setAlvoMapa({ titulo, detalhe, local: [longitude, latitude] });
    }

    // --------------------------------------------------------------
    // EXPORTAÇÃO
    // --------------------------------------------------------------

    function exportarCsv() {
        if (!relatorio) return;

        // BOM: o Excel reconhece os acentos (UTF-8).
        const arquivo = new Blob(["﻿" + montarCsv(relatorio, combustivel)], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(arquivo);
        const link = document.createElement("a");

        link.href = url;
        link.download = `${nomeDoArquivo(rastreador?.nome, relatorio)}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /** Imprime só o bloco do relatório, no tema claro (o título vira o nome do PDF). */
    function imprimir() {
        if (!relatorio) return;

        const raiz = document.documentElement;
        const tema = raiz.getAttribute("data-tema");
        const titulo = document.title;

        raiz.classList.add("imprimindo-relatorio");
        raiz.setAttribute("data-tema", "light");
        document.title = nomeDoArquivo(rastreador?.nome, relatorio);

        function terminar() {
            window.removeEventListener("afterprint", terminar);
            raiz.classList.remove("imprimindo-relatorio");

            if (tema) raiz.setAttribute("data-tema", tema);
            else raiz.removeAttribute("data-tema");

            document.title = titulo;
        }

        window.addEventListener("afterprint", terminar);
        window.print();
    }

    // --------------------------------------------------------------
    // DESENHO
    // --------------------------------------------------------------

    // Só compara se o período anterior ainda está guardado no servidor
    // (senão tudo daria "novo").
    const anterior = relatorio?.previous && relatorio.previous.from >= primeiroDia ? relatorio.previous : null;

    function indicadores(r: Relatorio) {
        const t = r.totals;
        const p: TotaisDoRelatorio | undefined = anterior?.totals;

        const lista: { rotulo: string; valor: string; icone: NomeIcone; tom: Tom; comparacao?: string | null }[] = [
            { rotulo: "Distância percorrida", valor: km(t.distanceKm), icone: "viagem", tom: "ok", comparacao: variacao(t.distanceKm, p?.distanceKm) },
            { rotulo: "Tempo em movimento", valor: duracao(t.movingSeconds), icone: "relogio", tom: "ok", comparacao: variacao(t.movingSeconds, p?.movingSeconds) },
            { rotulo: "Velocidade máxima", valor: `${t.maxSpeed} km/h`, icone: "velocidade", tom: "warn" },
            { rotulo: "Rotas", valor: String(t.routes), icone: "rota", tom: "neutral", comparacao: variacao(t.routes, p?.routes) },
        ];

        if (t.events !== undefined) {
            lista.push({ rotulo: "Alertas", valor: String(t.events), icone: "alertas", tom: "danger", comparacao: variacao(t.events, p?.events) });
        }

        if (r.stops) {
            lista.push({ rotulo: `Parado (${plural(r.stops.count, "parada", "paradas")})`, valor: duracao(r.stops.stoppedSeconds), icone: "parado", tom: "neutral" });
        }

        return (
            <div className="indicadores relatorio-indicadores">
                {lista.map((b) => {
                    const subiu = b.comparacao?.startsWith("+") || b.comparacao === "novo";

                    return (
                        <div key={b.rotulo} className="cartao indicador">
                            <span className={`indicador-icone tom-${b.tom}`}><Icone nome={b.icone} /></span>
                            <div>
                                <div className="indicador-valor">{b.valor}</div>
                                <div className="indicador-rotulo muted">{b.rotulo}</div>
                                {b.comparacao && (
                                    <span className={`selo ${subiu ? "tom-ok" : "tom-neutral"} relatorio-variacao`} title={anterior ? `${diaCurto(anterior.from, true)} a ${diaCurto(anterior.to, true)}` : undefined}>
                                        {b.comparacao} vs anterior
                                    </span>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        );
    }

    function tabelaDias(r: Relatorio) {
        const maximo = Math.max(0, ...r.days.map((d) => d.distanceKm));

        return (
            <table className="tabela-dados">
                <thead>
                    <tr>
                        <th>Dia</th>
                        <th>Distância</th>
                        <th className="num">Em movimento</th>
                        <th className="num">Vel. máx.</th>
                        <th className="num">Rotas</th>
                        <th>Saída – chegada</th>
                        <th className="num">Alertas</th>
                    </tr>
                </thead>
                <tbody>
                    {[...r.days].reverse().map((d) => (
                        <tr key={d.date} className={d.routes ? "" : "relatorio-sem-uso"}>
                            <td className="nowrap"><b>{diaCurto(d.date)}</b> <span className="muted">{diaDaSemana(d.date)}</span></td>
                            <td className="relatorio-celula-barra">
                                <span className="nowrap">{d.routes ? km(d.distanceKm) : "—"}</span>
                                <span className="relatorio-barra"><i style={{ width: largura(d.distanceKm, maximo) }} /></span>
                            </td>
                            <td className="nowrap num">{d.routes ? duracao(d.movingSeconds) : "—"}</td>
                            <td className="nowrap num">{d.routes ? `${d.maxSpeed} km/h` : "—"}</td>
                            <td className="nowrap num">{d.routes || "—"}</td>
                            <td className="nowrap">{d.routes ? `${hora(d.firstDepartureAt)} – ${hora(d.lastArrivalAt)}` : "—"}</td>
                            <td className="nowrap num">{d.events || "—"}</td>
                        </tr>
                    ))}
                </tbody>
                <tfoot>
                    <tr>
                        <td>Total</td>
                        <td className="nowrap">{km(r.totals.distanceKm)}</td>
                        <td className="nowrap num">{duracao(r.totals.movingSeconds)}</td>
                        <td className="nowrap num">{r.totals.maxSpeed} km/h</td>
                        <td className="nowrap num">{r.totals.routes}</td>
                        <td className="nowrap">{plural(r.totals.activeDays, "dia com uso", "dias com uso")}</td>
                        <td className="nowrap num">{r.totals.events ?? "—"}</td>
                    </tr>
                </tfoot>
            </table>
        );
    }

    function tabelaViagens(r: Relatorio) {
        if (!r.routes.length) return <p className="muted relatorio-vazio">Nenhuma viagem realizada no período.</p>;

        return (
            <>
                <table className="tabela-dados">
                    <thead>
                        <tr>
                            <th>Início</th>
                            <th>Fim</th>
                            <th className="num">Duração</th>
                            <th className="num">Distância</th>
                            <th className="num">Vel. máx.</th>
                            <th className="acoes-linha" />
                        </tr>
                    </thead>
                    <tbody>
                        {r.routes.slice(0, visiveis).map((rota) => (
                            <tr key={rota.id} className="clicavel" title="Ver no mapa" onClick={() => void abrirRota(rota)}>
                                <td className="nowrap"><b>{dataHora(rota.startedAt)}</b></td>
                                <td className="nowrap">{hora(rota.finishedAt)}</td>
                                <td className="nowrap num">{duracao(rota.durationSeconds)}</td>
                                <td className="nowrap num">{km(rota.distanceKm)}</td>
                                <td className="nowrap num">{rota.maxSpeed} km/h</td>
                                <td className="acoes-linha">
                                    {abrindoRota === rota.id ? <span className="girando pequeno" /> : <Icone nome="mapa" classe="pequeno" />}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {r.routes.length > visiveis && (
                    <div className="relatorio-mais">
                        <button className="link" type="button" onClick={() => setVisiveis((v) => v + VIAGENS_POR_PAGINA)}>
                            Mostrar mais ({r.routes.length - visiveis} restantes)
                        </button>
                    </div>
                )}
            </>
        );
    }

    function tabelaParadas(r: Relatorio) {
        const paradas = r.stops;

        if (!paradas) return null;

        const maior = paradas.longest;

        return (
            <>
                <div className="relatorio-resumo-paradas">
                    <div><span className="muted">Paradas</span><b>{paradas.count}</b></div>
                    <div><span className="muted">Tempo total parado</span><b>{duracao(paradas.stoppedSeconds)}</b></div>
                    {maior && (
                        <button
                            type="button"
                            className="relatorio-maior-parada"
                            title="Ver no mapa"
                            onClick={() => abrirLocal("Maior parada", `${duracao(maior.seconds)} parado · desde ${dataHora(maior.startedAt)}`, maior.latitude, maior.longitude)}
                        >
                            <span className="muted">Maior parada</span>
                            <b>{duracao(maior.seconds)} · desde {dataHora(maior.startedAt)}</b>
                        </button>
                    )}
                </div>

                {paradas.places.length === 0 ? (
                    <p className="muted relatorio-vazio">Nenhuma parada no período.</p>
                ) : (
                    <table className="tabela-dados">
                        <thead>
                            <tr>
                                <th>Locais onde mais parou</th>
                                <th className="num">Vezes</th>
                                <th className="num">Tempo parado</th>
                                <th>Última vez</th>
                                <th className="acoes-linha" />
                            </tr>
                        </thead>
                        <tbody>
                            {paradas.places.map((l, i) => (
                                <tr
                                    key={`${l.latitude},${l.longitude}`}
                                    className="clicavel"
                                    title="Ver no mapa"
                                    onClick={() => abrirLocal(`Local ${i + 1}`, `${plural(l.count, "vez", "vezes")} · ${duracao(l.stoppedSeconds)} parado · última vez ${dataHora(l.lastAt)}`, l.latitude, l.longitude)}
                                >
                                    <td>
                                        <span className="relatorio-local"><Icone nome="pino" classe="pequeno" /><b>Local {i + 1}</b></span>
                                        <div className="mono-pequeno muted">{l.latitude.toFixed(5)}, {l.longitude.toFixed(5)}</div>
                                    </td>
                                    <td className="nowrap num">{l.count}</td>
                                    <td className="nowrap num">{duracao(l.stoppedSeconds)}</td>
                                    <td className="nowrap">{dataHora(l.lastAt)}</td>
                                    <td className="acoes-linha">
                                        <a className="botao-icone" href={googleMaps(l.latitude, l.longitude)} target="_blank" rel="noopener" title="Abrir no Google Maps" onClick={(ev) => ev.stopPropagation()}>
                                            <Icone nome="externo" />
                                        </a>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </>
        );
    }

    function barraDeUso(chave: string, rotulo: string, distancia: number, maximo: number, sub: string) {
        return (
            <div key={chave} className={`relatorio-uso ${distancia ? "" : "relatorio-sem-uso"}`}>
                <div className="relatorio-uso-topo">
                    <span>{rotulo}</span>
                    <b>{distancia ? km(distancia) : "—"}</b>
                </div>
                <span className="relatorio-barra"><i style={{ width: largura(distancia, maximo) }} /></span>
                {distancia > 0 && <small className="muted">{sub}</small>}
            </div>
        );
    }

    function lateral(r: Relatorio) {
        const estimativa = estimarCombustivel(r.totals.distanceKm, combustivel);
        const maior = r.highlights?.longestRoute ?? null;
        const demorada = r.highlights?.longestDurationRoute ?? null;
        const maxPeriodo = Math.max(0, ...(r.dayParts || []).map((d) => d.distanceKm));
        const maxSemana = Math.max(0, ...(r.weekdays || []).map((d) => d.distanceKm));

        const linhaRota = (rotulo: string, rota: RotaDoRelatorio, valor: string) => (
            <button className="relatorio-linha clicavel" type="button" title="Ver no mapa" disabled={abrindoRota !== null} onClick={() => void abrirRota(rota)}>
                <span className="muted">{rotulo}</span>
                <b>{valor}</b>
                {abrindoRota === rota.id ? <span className="girando pequeno" /> : <Icone nome="direita" classe="pequeno" />}
            </button>
        );

        return (
            <aside className="relatorio-lateral">
                {r.averages && (
                    <section className="cartao relatorio-bloco">
                        <h2>Médias e destaques</h2>
                        <div className="relatorio-linha"><span className="muted">Km por dia de uso</span><b>{km(r.averages.kmPerActiveDay)}</b></div>
                        <div className="relatorio-linha"><span className="muted">Velocidade média em movimento</span><b>{r.averages.avgSpeedKmh.toFixed(0)} km/h</b></div>
                        <div className="relatorio-linha"><span className="muted">Rota média</span><b>{km(r.averages.avgRouteKm)} · {duracao(r.averages.avgRouteSeconds)}</b></div>
                        {maior && linhaRota("Maior rota", maior, `${km(maior.distanceKm)} · ${dataHora(maior.startedAt)}`)}
                        {demorada && demorada.id !== maior?.id && linhaRota("Rota mais demorada", demorada, `${duracao(demorada.durationSeconds)} · ${dataHora(demorada.startedAt)}`)}
                    </section>
                )}

                <section className="cartao relatorio-bloco">
                    <div className="painel-cabeca">
                        <h2>Custo estimado</h2>
                        <button className="link" type="button" onClick={() => setEditandoCombustivel(true)}>{combustivel ? "Editar" : "Configurar"}</button>
                    </div>
                    {estimativa && combustivel ? (
                        <>
                            <div className="relatorio-custo">{dinheiro(estimativa.custo)}</div>
                            <p className="muted pequeno">
                                {decimal(estimativa.litros, 1)} litros · {decimal(combustivel.kmPorLitro)} km/l · {dinheiro(combustivel.precoLitro)} o litro
                            </p>
                        </>
                    ) : (
                        <p className="muted pequeno">Informe o consumo do veículo e o preço do combustível para ver o gasto estimado do período.</p>
                    )}
                </section>

                {r.dayParts && r.weekdays && (
                    <section className="cartao relatorio-bloco">
                        <h2>Horários de uso</h2>
                        {r.dayParts.map((d) =>
                            barraDeUso(d.key, d.label, d.distanceKm, maxPeriodo, `${duracao(d.movingSeconds)} em movimento · ${plural(d.routes, "rota iniciada", "rotas iniciadas")}`)
                        )}
                        <h3>Por dia da semana</h3>
                        {r.weekdays.map((d) =>
                            barraDeUso(String(d.weekday), DIAS_DA_SEMANA[d.weekday], d.distanceKm, maxSemana, `${duracao(d.movingSeconds)} em movimento · ${plural(d.routes, "rota", "rotas")}`)
                        )}
                    </section>
                )}

                {r.events && (
                    <section className="cartao relatorio-bloco">
                        <h2>Alertas no período <span className="contador">{r.events.total}</span></h2>
                        {r.events.byType.length === 0 ? (
                            <p className="muted pequeno">Nenhum alerta no período.</p>
                        ) : (
                            r.events.byType.map((a) => {
                                const aparencia = aparenciaEvento({ type: a.type });

                                return (
                                    <div key={a.type} className="relatorio-linha">
                                        <span className="relatorio-alerta" style={{ color: aparencia.cor }}><Icone nome={aparencia.icone} classe="pequeno" /></span>
                                        <span>{rotuloAlerta(a.type, a.title)}</span>
                                        <b>{a.count}</b>
                                    </div>
                                );
                            })
                        )}
                    </section>
                )}
            </aside>
        );
    }

    let corpo;

    if (!rastreador) {
        corpo = (
            <div className="cartao vazio">
                <div className="avatar grande"><Icone nome="relatorios" /></div>
                <h3>Nenhum rastreador na sua lista</h3>
                <p className="muted">Adicione um rastreador no Início para ver os relatórios de uso por período.</p>
                <a className="botao" href="#/inicio">Ir para o Início</a>
            </div>
        );
    } else if (!conhecido) {
        corpo = <p className="aviso info">Este IMEI ({rastreador.imeiExibicao}) ainda não se comunicou com o servidor. Os relatórios começam assim que o rastreador se conectar.</p>;
    }

    const contagem: Record<Aba, number | null> = {
        dias: relatorio?.days.length ?? null,
        viagens: relatorio?.routes.length ?? null,
        paradas: relatorio?.stops?.places.length ?? null,
    };

    const abas: { id: Aba; rotulo: string; icone: NomeIcone }[] = [
        { id: "dias", rotulo: "Por dia", icone: "calendario" },
        { id: "viagens", rotulo: "Viagens", icone: "rota" },
        ...(relatorio && !relatorio.stops ? [] : [{ id: "paradas" as const, rotulo: "Paradas", icone: "pino" as const }]),
    ];

    return (
        <>
            <div className="relatorio-tela">
                <div className="tela-cabecalho">
                    <div>
                        <h1>Relatórios</h1>
                        <p className="muted">Uso do veículo por período, comparado com o período anterior. O servidor guarda os últimos {MAX_DIAS_PERIODO} dias.</p>
                    </div>
                    <div className="cabecalho-acoes">
                        <button className="botao secundario compacto" type="button" disabled={!relatorio} onClick={exportarCsv}>
                            <Icone nome="baixar" classe="pequeno" /> Exportar CSV
                        </button>
                        <button className="botao secundario compacto" type="button" disabled={!relatorio} onClick={imprimir} title="Imprimir ou salvar como PDF">
                            <Icone nome="imprimir" classe="pequeno" /> Imprimir / PDF
                        </button>
                        <button className="botao secundario compacto" type="button" disabled={!conhecido || carregando} onClick={() => setRecarga((r) => r + 1)}>
                            <Icone nome="atualizar" classe="pequeno" /> Atualizar
                        </button>
                        <select className="seletor-tela" aria-label="Rastreador" value={rastreador?.id ?? ""} disabled={e.rastreadores.length === 0} onChange={(ev) => selecionar(ev.target.value)}>
                            {e.rastreadores.map((r) => <option key={r.id} value={r.id}>{r.nome}</option>)}
                        </select>
                    </div>
                </div>

                {corpo}

                <div className={corpo ? "oculto" : ""}>
                    <div className="cartao relatorio-periodo">
                        <div className="relatorio-periodos" role="group" aria-label="Período">
                            {PERIODOS.map((p) => {
                                const ativo = p.chave === "personalizado" ? editando || periodo === "personalizado" : !editando && periodo === p.chave;

                                return (
                                    <button key={p.chave} type="button" className={`relatorio-periodo-botao ${ativo ? "ativo" : ""}`} aria-pressed={ativo} onClick={() => escolherPeriodo(p.chave)}>
                                        {p.chave === "personalizado" && <Icone nome="calendario" classe="pequeno" />}
                                        {p.chave === "personalizado" && personalizado && periodo === "personalizado"
                                            ? `${diaCurto(personalizado.from)} – ${diaCurto(personalizado.to)}`
                                            : p.rotulo}
                                    </button>
                                );
                            })}
                            <span className="espaco" />
                            <span className="muted relatorio-intervalo">
                                {diaCurto(intervalo.from, true)} a {diaCurto(intervalo.to, true)}
                                {relatorio && ` · ${plural(relatorio.totals.activeDays, "dia com uso", "dias com uso")}`}
                                {anterior && ` · comparado com ${diaCurto(anterior.from)} a ${diaCurto(anterior.to)}`}
                            </span>
                        </div>

                        {editando && (
                            <form className="relatorio-personalizado" onSubmit={aplicarPersonalizado}>
                                <label>
                                    <span className="muted">De</span>
                                    <input type="date" value={rascunho.from} min={primeiroDia} max={diaDeHoje} onChange={(ev) => setRascunho((r) => ({ ...r, from: ev.target.value }))} />
                                </label>
                                <label>
                                    <span className="muted">até</span>
                                    <input type="date" value={rascunho.to} min={rascunho.from || primeiroDia} max={diaDeHoje} onChange={(ev) => setRascunho((r) => ({ ...r, to: ev.target.value }))} />
                                </label>
                                <button className="botao compacto" type="submit">Ver relatório</button>
                                <button className="botao secundario compacto" type="button" onClick={() => { setEditando(false); setErroPeriodo(null); }}>Cancelar</button>
                                {erroPeriodo && <span className="relatorio-erro-periodo">{erroPeriodo}</span>}
                            </form>
                        )}
                    </div>

                    {!relatorio ? (
                        carregando ? (
                            <div className="relatorio-carregando"><div className="girando" /></div>
                        ) : erro ? (
                            <div className="aviso erro relatorio-falha">
                                <span>{erro}</span>
                                <button className="link" type="button" onClick={() => setRecarga((r) => r + 1)}>Tentar novamente</button>
                            </div>
                        ) : null
                    ) : (
                        <div className={carregando ? "relatorio-recarregando" : ""}>
                            {indicadores(relatorio)}

                            <div className="relatorio-grade">
                                <section className="cartao relatorio-lista">
                                    <div className="abas-linha">
                                        {abas.map((a) => (
                                            <button key={a.id} className={`aba-linha ${aba === a.id ? "ativa" : ""}`} type="button" onClick={() => setAba(a.id)}>
                                                <Icone nome={a.icone} classe="pequeno" />
                                                {a.rotulo} {contagem[a.id] !== null && <span className="contador">{contagem[a.id]}</span>}
                                            </button>
                                        ))}
                                    </div>
                                    <div className="relatorio-tabela">
                                        {aba === "dias" ? tabelaDias(relatorio) : aba === "viagens" ? tabelaViagens(relatorio) : tabelaParadas(relatorio)}
                                    </div>
                                </section>

                                {lateral(relatorio)}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {relatorio && rastreador && <Impressao relatorio={relatorio} nome={rastreador.nome} combustivel={combustivel} anterior={anterior} />}

            {alvoMapa && <MapaModal alvo={alvoMapa} aoFechar={() => setAlvoMapa(null)} />}

            {editandoCombustivel && rastreador && (
                <CombustivelModal
                    atual={combustivel}
                    aoFechar={() => setEditandoCombustivel(false)}
                    aoSalvar={(novo) => {
                        salvarCombustivel(rastreador.id, novo);
                        setCombustivel(novo);
                        setEditandoCombustivel(false);
                    }}
                />
            )}
        </>
    );
}
