// web/src/telas/Historico.tsx
//
// Tela Histórico (src/screens/History do app), em layout de painel web:
//   - topo: rastreador e o dia (‹ dia ›, Hoje, calendário com os dias que
//     têm dados; o servidor guarda 365 dias);
//   - indicadores do dia (trajeto completo: distância, velocidade máxima,
//     primeira e última posição, posições que chegaram atrasadas);
//   - à esquerda, Rotas / Paradas / Alertas do dia em tabelas, SEM limite
//     de quantidade;
//   - à direita, o mapa do dia: o trajeto completo, as paradas e os
//     alertas. Clicar numa rota desenha todos os pontos dela; numa parada
//     ou num alerta, leva o mapa até lá. (No app isso abre a tela Mapa.)
//
// Dados (as mesmas rotas do app):
//   GET /api/tracker/:imei/history/day/:dia      rotas, paradas e alertas
//   GET /api/tracker/:imei/positions?date=:dia   todas as posições do dia
//   GET /api/tracker/:imei/history/days?month=   dias com dados (calendário)
//   GET /api/tracker/:imei/history/routes/:id    uma rota com todos os pontos
//
// Carregada sob demanda (React.lazy no App.tsx), como o Mapa.

import type { GeoJSONSource, LngLatLike, MapLayerMouseEvent } from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Calendario } from "../componentes/Calendario";
import { avisar } from "../componentes/ui";
import { diaPorExtenso, hoje, primeiroDia, resumirDia, rotuloDia, somarDias, type PosicaoDoDia } from "../dias";
import { doServidor, selecionado, selecionar, useEstado } from "../estado";
import { Icone, type NomeIcone } from "../icones";
import { corPrimaria, criarMapa, maplibregl, temPosicao, ZOOM_RASTREADOR, type Ponto } from "../mapa/base";
import { aparenciaEvento, formatarDistancia, formatarDuracao, formatarHora, formatarKm } from "../status";
import type { Gps, Tom } from "../tipos";

import "../estilos/historico.css";

// Hoje, os dados são conferidos de novo de tempos em tempos.
const ATUALIZAR_HOJE_MS = 60 * 1000;

const COR_TRAJETO = "#8A96A3";
const COR_PARADA = "#C77700";
const COR_INICIO = "#2E8B57";
const COR_FIM = "#C0392B";

interface Rota {
    id: string;
    startedAt: string;
    finishedAt: string | null;
    distanceKm: number;
    maxSpeed: number;
    startLocation: Gps | null;
    endLocation: Gps | null;
}

interface Parada extends Gps {
    id: string;
    stoppedAt: string;
}

interface Alerta {
    id: string;
    type: string;
    title: string;
    message: string;
    latitude: number | null;
    longitude: number | null;
    createdAt: string;
    data?: Record<string, unknown> | null;
}

interface DadosDoDia {
    routes: Rota[];
    locations: Parada[];
    events: Alerta[];
}

type Aba = "rotas" | "paradas" | "alertas";

type Selecao = { tipo: Aba; id: string } | null;

const ABAS: { id: Aba; rotulo: string; icone: NomeIcone }[] = [
    { id: "rotas", rotulo: "Rotas", icone: "rota" },
    { id: "paradas", rotulo: "Paradas", icone: "pino" },
    { id: "alertas", rotulo: "Alertas", icone: "alertas" },
];

function linha(pontos: Ponto[]) {
    return { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: pontos } };
}

function pontosGeo(itens: { id: string; ponto: Ponto; cor?: string }[]) {
    return {
        type: "FeatureCollection" as const,
        features: itens.map((item) => ({
            type: "Feature" as const,
            properties: { id: item.id, cor: item.cor || COR_PARADA },
            geometry: { type: "Point" as const, coordinates: item.ponto },
        })),
    };
}

function enquadrar(mapa: maplibregl.Map, pontos: Ponto[]) {
    if (pontos.length === 0) return;

    if (pontos.length === 1) {
        mapa.flyTo({ center: pontos[0], zoom: ZOOM_RASTREADOR, speed: 1.6 });
        return;
    }

    const limites = new maplibregl.LngLatBounds(pontos[0], pontos[0]);

    pontos.forEach((p) => limites.extend(p));
    mapa.fitBounds(limites, { padding: 60, maxZoom: ZOOM_RASTREADOR, duration: 600 });
}

function googleMaps(latitude: number, longitude: number) {
    return `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export default function Historico({ visivel }: { visivel: boolean }) {
    const e = useEstado();
    const rastreador = selecionado(e);
    const conhecido = Boolean(doServidor(rastreador, e));
    const imei = rastreador?.imei ?? null;

    const [dia, setDia] = useState(hoje);
    const [calendarioAberto, setCalendarioAberto] = useState(false);
    const [aba, setAba] = useState<Aba>("rotas");

    const [dados, setDados] = useState<DadosDoDia | null>(null);
    const [posicoes, setPosicoes] = useState<PosicaoDoDia[]>([]);
    const [carregando, setCarregando] = useState(false);
    const [erro, setErro] = useState<string | null>(null);
    const [erroTrajeto, setErroTrajeto] = useState(false);
    const [recarga, setRecarga] = useState(0);

    const [selecao, setSelecao] = useState<Selecao>(null);
    const [abrindoRota, setAbrindoRota] = useState<string | null>(null);

    const area = useRef<HTMLDivElement>(null);
    const mapa = useRef<maplibregl.Map | null>(null);
    const destaque = useRef<maplibregl.Marker | null>(null);

    // O mapa (camadas e cliques) lê sempre os valores mais novos daqui.
    const dadosRef = useRef(dados);
    const posicoesRef = useRef(posicoes);
    const pontosDaRota = useRef<Ponto[]>([]);
    const enquadrarAoCarregar = useRef(true);

    dadosRef.current = dados;
    posicoesRef.current = posicoes;

    const diaDeHoje = hoje();
    const minimo = primeiroDia();

    // --------------------------------------------------------------
    // CARGA DO DIA
    // --------------------------------------------------------------

    // Trocou o rastreador ou o dia: começa do zero.
    useEffect(() => {
        setDados(null);
        setPosicoes([]);
        setErro(null);
        setErroTrajeto(false);
        setSelecao(null);
        pontosDaRota.current = [];
        enquadrarAoCarregar.current = true;
    }, [imei, dia]);

    useEffect(() => {
        if (!imei || !conhecido) return;

        let vivo = true;

        setCarregando(true);

        const historico = api.get<DadosDoDia>(`/api/tracker/${imei}/history/day/${dia}`);
        const trajeto = api.get<{ positions: PosicaoDoDia[] }>(`/api/tracker/${imei}/positions?date=${dia}`);

        Promise.allSettled([historico, trajeto]).then(([h, t]) => {
            if (!vivo) return;

            if (h.status === "fulfilled") {
                setDados({ routes: h.value.routes || [], locations: h.value.locations || [], events: h.value.events || [] });
                setErro(null);
            } else {
                setErro((h.reason as Error).message || "Não foi possível carregar este dia do servidor.");
            }

            if (t.status === "fulfilled") {
                setPosicoes(Array.isArray(t.value.positions) ? t.value.positions : []);
                setErroTrajeto(false);
            } else {
                setErroTrajeto(true);
            }

            setCarregando(false);
        });

        return () => {
            vivo = false;
        };
    }, [imei, dia, conhecido, recarga]);

    // Hoje e com a tela aberta: confere de novo de tempos em tempos.
    useEffect(() => {
        if (!visivel || dia !== diaDeHoje) return;

        const timer = setInterval(() => setRecarga((r) => r + 1), ATUALIZAR_HOJE_MS);

        return () => clearInterval(timer);
    }, [visivel, dia, diaDeHoje]);

    const carregarMarcas = useCallback(
        async (mes: string) => {
            if (!imei) return [];

            const resposta = await api.get<{ days: { date: string }[] }>(`/api/tracker/${imei}/history/days?month=${mes}`);

            return (resposta.days || []).map((d) => d.date);
        },
        [imei]
    );

    // --------------------------------------------------------------
    // MAPA
    // --------------------------------------------------------------

    function fonte(id: string) {
        return mapa.current?.getSource(id) as GeoJSONSource | undefined;
    }

    /** Põe os dados atuais nas camadas do mapa. */
    function desenhar() {
        const m = mapa.current;

        if (!m || !m.getSource("trajeto")) return;

        const d = dadosRef.current;
        const rota = pontosDaRota.current;

        fonte("trajeto")?.setData(linha(posicoesRef.current.map((p): Ponto => [p.longitude, p.latitude])));
        fonte("rota")?.setData(linha(rota));
        fonte("extremos")?.setData(
            pontosGeo(rota.length > 1 ? [{ id: "inicio", ponto: rota[0], cor: COR_INICIO }, { id: "fim", ponto: rota[rota.length - 1], cor: COR_FIM }] : [])
        );
        fonte("paradas")?.setData(pontosGeo((d?.locations || []).map((p) => ({ id: p.id, ponto: [p.longitude, p.latitude] }))));
        fonte("alertas")?.setData(
            pontosGeo(
                (d?.events || [])
                    .filter((a) => typeof a.latitude === "number" && typeof a.longitude === "number")
                    .map((a) => ({ id: a.id, ponto: [a.longitude as number, a.latitude as number], cor: aparenciaEvento(a).cor }))
            )
        );
    }

    /** Camadas próprias (recriadas a cada estilo novo, inclusive ao trocar o tema). */
    function prepararCamadas() {
        const m = mapa.current;

        if (!m) return;

        const vazio = { type: "FeatureCollection" as const, features: [] };

        for (const id of ["trajeto", "rota", "extremos", "paradas", "alertas"]) {
            if (!m.getSource(id)) m.addSource(id, { type: "geojson", data: vazio });
        }

        const camadas: maplibregl.LayerSpecification[] = [
            { id: "trajeto-linha", type: "line", source: "trajeto", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": COR_TRAJETO, "line-width": 3, "line-opacity": 0.75 } },
            { id: "rota-linha", type: "line", source: "rota", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": corPrimaria(), "line-width": 6, "line-opacity": 0.95 } },
            { id: "paradas-ponto", type: "circle", source: "paradas", paint: { "circle-radius": 6, "circle-color": ["get", "cor"], "circle-stroke-width": 2, "circle-stroke-color": "#FFFFFF" } },
            { id: "alertas-ponto", type: "circle", source: "alertas", paint: { "circle-radius": 6, "circle-color": ["get", "cor"], "circle-stroke-width": 2, "circle-stroke-color": "#FFFFFF" } },
            { id: "extremos-ponto", type: "circle", source: "extremos", paint: { "circle-radius": 7, "circle-color": ["get", "cor"], "circle-stroke-width": 2, "circle-stroke-color": "#FFFFFF" } },
        ];

        for (const camada of camadas) {
            if (!m.getLayer(camada.id)) m.addLayer(camada);
        }

        desenhar();
    }

    useEffect(() => {
        if (!area.current) return;

        const criado = criarMapa(area.current);
        const m = criado.mapa;

        mapa.current = m;
        m.on("style.load", prepararCamadas);

        // Clicar numa parada ou num alerta do mapa seleciona na lista.
        function aoClicar(tipo: Aba) {
            return (evento: MapLayerMouseEvent) => {
                const id = evento.features?.[0]?.properties?.id;

                if (id) {
                    setAba(tipo);
                    escolher({ tipo, id: String(id) });
                }
            };
        }

        m.on("click", "paradas-ponto", aoClicar("paradas"));
        m.on("click", "alertas-ponto", aoClicar("alertas"));

        for (const camada of ["paradas-ponto", "alertas-ponto"]) {
            m.on("mouseenter", camada, () => (m.getCanvas().style.cursor = "pointer"));
            m.on("mouseleave", camada, () => (m.getCanvas().style.cursor = ""));
        }

        return () => {
            destaque.current?.remove();
            destaque.current = null;
            mapa.current = null;
            criado.destruir();
        };
        // O mapa nasce uma vez; as funções acima leem os refs.
    }, []);

    // A tela (ou o conteúdo, sem rastreador conhecido) estava escondida:
    // o MapLibre precisa medir de novo.
    const mostrarConteudo = Boolean(rastreador && conhecido);

    useEffect(() => {
        if (!visivel || !mostrarConteudo) return;

        const quadro = requestAnimationFrame(() => mapa.current?.resize());

        return () => cancelAnimationFrame(quadro);
    }, [visivel, mostrarConteudo]);

    // Dados novos: redesenha e, na primeira carga do dia, enquadra o trajeto.
    useEffect(() => {
        desenhar();

        const m = mapa.current;

        if (!m || !dados || !enquadrarAoCarregar.current) return;

        const pontos: Ponto[] = posicoes.length
            ? posicoes.map((p) => [p.longitude, p.latitude])
            : dados.locations.map((p) => [p.longitude, p.latitude]);

        if (pontos.length) {
            enquadrarAoCarregar.current = false;
            enquadrar(m, pontos);
        }
        // desenhar() lê os refs.
    }, [dados, posicoes]);

    // --------------------------------------------------------------
    // SELEÇÃO
    // --------------------------------------------------------------

    function marcar(ponto: Ponto | null) {
        destaque.current?.remove();
        destaque.current = null;

        if (!ponto || !mapa.current) return;

        destaque.current = new maplibregl.Marker({ color: corPrimaria() }).setLngLat(ponto as LngLatLike).addTo(mapa.current);
        mapa.current.flyTo({ center: ponto, zoom: Math.max(mapa.current.getZoom(), ZOOM_RASTREADOR), speed: 1.6 });
    }

    async function escolher(nova: Selecao) {
        setSelecao(nova);

        if (!nova) {
            pontosDaRota.current = [];
            marcar(null);
            desenhar();

            const m = mapa.current;

            if (m) enquadrar(m, posicoesRef.current.map((p) => [p.longitude, p.latitude]));
            return;
        }

        const d = dadosRef.current;

        if (nova.tipo === "paradas") {
            const parada = d?.locations.find((p) => p.id === nova.id);

            pontosDaRota.current = [];
            desenhar();
            marcar(parada ? [parada.longitude, parada.latitude] : null);
            return;
        }

        if (nova.tipo === "alertas") {
            const alerta = d?.events.find((a) => a.id === nova.id);

            pontosDaRota.current = [];
            desenhar();
            marcar(alerta && typeof alerta.latitude === "number" && typeof alerta.longitude === "number" ? [alerta.longitude, alerta.latitude] : null);
            return;
        }

        // Rota: busca todos os pontos.
        if (!imei) return;

        marcar(null);
        setAbrindoRota(nova.id);

        try {
            const detalhe = await api.get<{ points: Gps[] }>(`/api/tracker/${imei}/history/routes/${encodeURIComponent(nova.id)}`);
            const pontos = (detalhe.points || []).filter(temPosicao).map((p): Ponto => [p.longitude, p.latitude]);

            if (pontos.length === 0) {
                avisar("Não foi possível carregar os pontos desta rota do servidor.", { tom: "erro", titulo: "Rota indisponível" });
                return;
            }

            pontosDaRota.current = pontos;
            desenhar();

            if (mapa.current) enquadrar(mapa.current, pontos);
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Rota indisponível" });
        } finally {
            setAbrindoRota(null);
        }
    }

    // --------------------------------------------------------------
    // DESENHO
    // --------------------------------------------------------------

    const resumo = resumirDia(posicoes);
    const temDados = resumo.total > 0;

    const indicadores: { rotulo: string; valor: string; icone: NomeIcone; tom: Tom }[] = [
        { rotulo: "Percorridos no dia", valor: temDados ? formatarDistancia(resumo.km) : "—", icone: "viagem", tom: "ok" },
        { rotulo: "Velocidade máxima", valor: temDados ? `${Math.round(resumo.velocidadeMax)} km/h` : "—", icone: "velocidade", tom: "warn" },
        { rotulo: "Primeira e última posição", valor: temDados ? `${formatarHora(resumo.primeira)} – ${formatarHora(resumo.ultima)}` : "—", icone: "relogio", tom: "neutral" },
        {
            rotulo: resumo.atrasadas ? `Posições (${resumo.atrasadas} atrasadas)` : "Posições registradas",
            valor: String(resumo.total),
            icone: "satelite",
            tom: "neutral",
        },
    ];

    const contagem: Record<Aba, number> = {
        rotas: dados?.routes.length ?? 0,
        paradas: dados?.locations.length ?? 0,
        alertas: dados?.events.length ?? 0,
    };

    function tabela() {
        if (!dados) {
            return carregando ? <div className="girando" /> : erro ? <p className="aviso erro">{erro}</p> : null;
        }

        if (aba === "rotas") {
            if (!dados.routes.length) return <p className="muted historico-vazio">Nenhuma rota registrada neste dia.</p>;

            return (
                <table className="tabela-dados">
                    <thead>
                        <tr><th>Início</th><th>Fim</th><th>Duração</th><th className="num">Distância</th><th className="num">Vel. máx.</th></tr>
                    </thead>
                    <tbody>
                        {dados.routes.map((r) => (
                            <tr
                                key={r.id}
                                className={`clicavel ${selecao?.tipo === "rotas" && selecao.id === r.id ? "selecionada" : ""}`}
                                onClick={() => !abrindoRota && escolher({ tipo: "rotas", id: r.id })}
                            >
                                <td className="nowrap">{formatarHora(r.startedAt)}</td>
                                <td className="nowrap">
                                    {r.finishedAt ? formatarHora(r.finishedAt) : <span className="selo tom-ok">Em andamento</span>}
                                </td>
                                <td className="nowrap">{formatarDuracao(r.startedAt, r.finishedAt ?? new Date().toISOString())}</td>
                                <td className="nowrap num">{formatarKm(r.distanceKm)}</td>
                                <td className="nowrap num">
                                    {abrindoRota === r.id ? <span className="girando pequeno" /> : `${Math.round(r.maxSpeed)} km/h`}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            );
        }

        if (aba === "paradas") {
            if (!dados.locations.length) return <p className="muted historico-vazio">Nenhuma parada registrada neste dia.</p>;

            return (
                <table className="tabela-dados">
                    <thead>
                        <tr><th>Chegada</th><th>Local</th><th className="acoes-linha" /></tr>
                    </thead>
                    <tbody>
                        {dados.locations.map((p) => (
                            <tr
                                key={p.id}
                                className={`clicavel ${selecao?.tipo === "paradas" && selecao.id === p.id ? "selecionada" : ""}`}
                                onClick={() => escolher({ tipo: "paradas", id: p.id })}
                            >
                                <td className="nowrap"><b>{formatarHora(p.stoppedAt)}</b></td>
                                <td className="mono-pequeno muted">{p.latitude.toFixed(5)}, {p.longitude.toFixed(5)}</td>
                                <td className="acoes-linha">
                                    <a className="botao-icone" href={googleMaps(p.latitude, p.longitude)} target="_blank" rel="noopener" title="Abrir no Google Maps" onClick={(ev) => ev.stopPropagation()}>
                                        <Icone nome="externo" />
                                    </a>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            );
        }

        if (!dados.events.length) return <p className="muted historico-vazio">Nenhum alerta registrado neste dia.</p>;

        return (
            <table className="tabela-dados">
                <thead>
                    <tr><th>Horário</th><th>Tipo</th><th>Alerta</th></tr>
                </thead>
                <tbody>
                    {dados.events.map((a) => {
                        const aparencia = aparenciaEvento(a);
                        const comPosicao = typeof a.latitude === "number" && typeof a.longitude === "number";

                        return (
                            <tr
                                key={a.id}
                                className={`${comPosicao ? "clicavel" : ""} ${selecao?.tipo === "alertas" && selecao.id === a.id ? "selecionada" : ""}`}
                                onClick={() => comPosicao && escolher({ tipo: "alertas", id: a.id })}
                                title={comPosicao ? undefined : "Alerta sem posição"}
                            >
                                <td className="nowrap">{formatarHora(a.createdAt)}</td>
                                <td className="nowrap">
                                    <span className="historico-tipo" style={{ color: aparencia.cor }}>
                                        <Icone nome={aparencia.icone} classe="pequeno" /> {aparencia.rotulo}
                                    </span>
                                </td>
                                <td>
                                    <b>{a.title}</b>
                                    {a.message && <div className="muted pequeno">{a.message}</div>}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        );
    }

    let corpo;

    if (!rastreador) {
        corpo = (
            <div className="cartao vazio">
                <div className="avatar grande"><Icone nome="historico" /></div>
                <h3>Nenhum rastreador na sua lista</h3>
                <p className="muted">Adicione um rastreador no Início para ver as rotas, paradas e alertas de cada dia.</p>
                <a className="botao" href="#/inicio">Ir para o Início</a>
            </div>
        );
    } else if (!conhecido) {
        corpo = <p className="aviso info">Este IMEI ({rastreador.imeiExibicao}) ainda não se comunicou com o servidor. O histórico começa assim que o rastreador se conectar.</p>;
    }

    return (
        <>
            <div className="tela-cabecalho">
                <div>
                    <h1>Histórico</h1>
                    <p className="muted">Rotas, paradas e alertas de cada dia. O servidor guarda os últimos 365 dias.</p>
                </div>
                <div className="cabecalho-acoes">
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
                <div className="historico-dia cartao">
                    <button className="botao-icone" type="button" aria-label="Dia anterior" disabled={dia <= minimo} onClick={() => setDia(somarDias(dia, -1))}>
                        <Icone nome="esquerda" />
                    </button>
                    <button className="historico-dia-rotulo" type="button" data-abre-calendario aria-label="Escolher o dia no calendário" onClick={() => setCalendarioAberto((a) => !a)}>
                        <b>{rotuloDia(dia)}</b>
                        <span className="muted">{diaPorExtenso(dia)}</span>
                    </button>
                    <button className="botao-icone" type="button" aria-label="Próximo dia" disabled={dia >= diaDeHoje} onClick={() => setDia(somarDias(dia, 1))}>
                        <Icone nome="direita" />
                    </button>
                    <span className="espaco" />
                    <button className={`botao compacto ${dia === diaDeHoje ? "" : "secundario"}`} type="button" onClick={() => setDia(diaDeHoje)}>Hoje</button>
                    <button className="botao secundario compacto" type="button" data-abre-calendario onClick={() => setCalendarioAberto((a) => !a)}>
                        <Icone nome="calendario" classe="pequeno" /> Calendário
                    </button>

                    {calendarioAberto && (
                        <Calendario
                            selecionado={dia}
                            minimo={minimo}
                            maximo={diaDeHoje}
                            carregarMarcas={carregarMarcas}
                            aoFechar={() => setCalendarioAberto(false)}
                            aoEscolher={(escolhido) => {
                                setDia(escolhido);
                                setCalendarioAberto(false);
                            }}
                        />
                    )}
                </div>

                <div className="indicadores">
                    {indicadores.map((b) => (
                        <div key={b.icone} className="cartao indicador">
                            <span className={`indicador-icone tom-${b.tom}`}><Icone nome={b.icone} /></span>
                            <div>
                                <div className="indicador-valor">{b.valor}</div>
                                <div className="indicador-rotulo muted">{b.rotulo}</div>
                            </div>
                        </div>
                    ))}
                </div>

                {erroTrajeto && <p className="aviso erro">Não foi possível carregar o trajeto do dia do servidor.</p>}

                <div className="historico-grade">
                    <section className="cartao historico-lista">
                        <div className="abas-linha">
                            {ABAS.map((a) => (
                                <button key={a.id} className={`aba-linha ${aba === a.id ? "ativa" : ""}`} type="button" onClick={() => setAba(a.id)}>
                                    <Icone nome={a.icone} classe="pequeno" />
                                    {a.rotulo} <span className="contador">{contagem[a.id]}</span>
                                </button>
                            ))}
                        </div>
                        <div className="historico-tabela">{tabela()}</div>
                    </section>

                    <section className="cartao historico-mapa">
                        <div className="historico-mapa-area">
                            {/* className fixo: o MapLibre põe classes próprias neste elemento. */}
                            <div ref={area} className="mapa" />
                            {!carregando && dados && !temDados && !dados.locations.length && (
                                <div className="mapa-vazio cartao"><p>Nenhuma posição registrada neste dia.</p></div>
                            )}
                        </div>
                        <div className="historico-legenda">
                            <span><i className="traco" style={{ background: COR_TRAJETO }} /> Trajeto do dia</span>
                            <span><i className="traco" style={{ background: "var(--primary)" }} /> Rota escolhida</span>
                            <span><i className="bola" style={{ background: COR_PARADA }} /> Parada</span>
                            <span><i className="bola" style={{ background: COR_INICIO }} /> Início <i className="bola" style={{ background: COR_FIM }} /> Fim</span>
                            <span className="espaco" />
                            {selecao && (
                                <button className="link" type="button" onClick={() => escolher(null)}>Ver o dia inteiro</button>
                            )}
                        </div>
                    </section>
                </div>
            </div>
        </>
    );
}
