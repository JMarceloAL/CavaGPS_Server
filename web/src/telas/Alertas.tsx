// web/src/telas/Alertas.tsx
//
// Tela Alertas e cercas (src/screens/Alerts e GeofenceEditorModal do
// app), em layout de painel web:
//   - à esquerda, os alertas avaliados pelo servidor (excesso de
//     velocidade, ignição fora de horário, sem comunicação, corte de
//     alimentação), salvos de uma vez;
//   - à direita, as cercas virtuais: a lista e o mapa com todas elas e o
//     rastreador. Criar/editar é no próprio mapa (clique ou arraste o
//     centro, escolha o raio e os avisos de entrada e saída);
//   - embaixo, os alertas recentes do rastreador (os 200 que o servidor
//     guarda na lista; todos ficam no Histórico, aba Alertas), com os
//     novos chegando pelo WebSocket.
//
// Dados (as mesmas rotas do app):
//   GET/PUT          /api/tracker/:imei/settings
//   GET/POST         /api/tracker/:imei/geofences
//   PUT/DELETE       /api/tracker/:imei/geofences/:id
//   GET              /api/tracker/:imei/events?limit=200&since=
//
// Conta sem a permissão "alertas" (tela Usuários) só vê: o formulário fica
// travado e não há criar/editar/remover cerca (o servidor recusa também).
//
// Carregada sob demanda (React.lazy no App.tsx), por causa do mapa.

import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { avisar, confirmar, Interruptor, useRelogio } from "../componentes/ui";
import { doServidor, selecionado, selecionar, useEstado, useOuvir } from "../estado";
import { Icone } from "../icones";
import { rotuloAlerta } from "../relatorio";
import { usePermissoes } from "../perfil";
import { circuloGeo, corPrimaria, criarMapa, maplibregl, temPosicao, ZOOM_RASTREADOR, type Ponto } from "../mapa/base";
import { aparenciaEvento, formatarHaQuanto, formatarHora } from "../status";

import "../estilos/alertas.css";

// Limites do servidor (data/trackerStore.js).
const MAX_CERCAS = 20;
const RAIO_MIN_M = 50;
const RAIO_MAX_M = 50000;
const MAX_EVENTOS = 200;

const RAIOS = [100, 200, 500, 1000, 2000, 5000];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const COR_RASTREADOR = "#2980B9";

interface ConfigAlertas {
    speed: { enabled: boolean; limitKmh: number };
    ignition: { enabled: boolean; start: string; end: string };
    offline: { enabled: boolean; minutes: number };
    powerCut: { enabled: boolean };
}

// Os números ficam como texto enquanto o usuário digita.
interface FormAlertas {
    velocidade: boolean;
    limite: string;
    ignicao: boolean;
    inicio: string;
    fim: string;
    semComunicacao: boolean;
    minutos: string;
    corte: boolean;
}

interface Cerca {
    id: string;
    name: string;
    latitude: number;
    longitude: number;
    radiusMeters: number;
    notifyEnter: boolean;
    notifyExit: boolean;
    createdAt?: string;
}

interface Evento {
    id: string;
    type: string;
    title: string;
    message: string;
    latitude: number | null;
    longitude: number | null;
    createdAt: string;
    data?: Record<string, unknown> | null;
}

/** Cerca sendo criada (id null) ou editada. */
interface Edicao {
    id: string | null;
    nome: string;
    centro: Ponto | null;
    raio: string;
    entrar: boolean;
    sair: boolean;
}

function paraForm(c: ConfigAlertas): FormAlertas {
    return {
        velocidade: c.speed.enabled,
        limite: String(c.speed.limitKmh),
        ignicao: c.ignition.enabled,
        inicio: c.ignition.start,
        fim: c.ignition.end,
        semComunicacao: c.offline.enabled,
        minutos: String(c.offline.minutes),
        corte: c.powerCut.enabled,
    };
}

function mesmoForm(a: FormAlertas, b: FormAlertas) {
    return (Object.keys(a) as (keyof FormAlertas)[]).every((k) => a[k] === b[k]);
}

/** 1500 -> "1,5 km"; 200 -> "200 m" */
function formatarRaio(metros: number) {
    return metros >= 1000 ? `${String(metros / 1000).replace(".", ",")} km` : `${metros} m`;
}

function avisosDa(cerca: Pick<Cerca, "notifyEnter" | "notifyExit">) {
    return [cerca.notifyEnter ? "entrada" : null, cerca.notifyExit ? "saída" : null].filter(Boolean).join(" e ");
}

function googleMaps(latitude: number, longitude: number) {
    return `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
}

/** "31/10 14:32" */
function dataHora(iso: string) {
    const data = new Date(iso);

    return Number.isNaN(data.getTime())
        ? "—"
        : `${data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${formatarHora(iso)}`;
}

function enquadrar(mapa: maplibregl.Map, pontos: Ponto[], animar = true) {
    if (!pontos.length) return;

    if (pontos.length === 1) {
        mapa.jumpTo({ center: pontos[0], zoom: ZOOM_RASTREADOR - 1 });
        return;
    }

    const limites = new maplibregl.LngLatBounds(pontos[0], pontos[0]);

    pontos.forEach((p) => limites.extend(p));
    mapa.fitBounds(limites, { padding: 50, maxZoom: ZOOM_RASTREADOR, duration: animar ? 600 : 0 });
}

/** Pontos da borda de uma cerca (para enquadrar). */
function bordaDa(centro: Ponto, raio: number): Ponto[] {
    return circuloGeo(centro, raio, 16).coordinates[0];
}

// ------------------------------------------------------------------
// PEÇAS
// ------------------------------------------------------------------

function ItemAlerta({ titulo, ajuda, ligado, aoMudar, children }: { titulo: string; ajuda: string; ligado: boolean; aoMudar: (v: boolean) => void; children?: ReactNode }) {
    return (
        <div className={`alerta-item ${ligado ? "ligado" : ""}`}>
            <div className="alerta-item-topo">
                <div>
                    <b>{titulo}</b>
                    <p className="muted">{ajuda}</p>
                </div>
                <Interruptor ligado={ligado} aoMudar={aoMudar} rotulo={titulo} />
            </div>
            {ligado && children && <div className="alerta-item-campos">{children}</div>}
        </div>
    );
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export default function Alertas({ visivel }: { visivel: boolean }) {
    const e = useEstado();
    const rastreador = selecionado(e);
    const dados = doServidor(rastreador, e);
    const conhecido = Boolean(dados);
    const imei = rastreador?.imei ?? null;
    const posicao: Ponto | null = temPosicao(dados?.gps) ? [dados!.gps!.longitude, dados!.gps!.latitude] : null;
    const podeEditar = usePermissoes().alertas;

    const [salvo, setSalvo] = useState<FormAlertas | null>(null);
    const [form, setForm] = useState<FormAlertas | null>(null);
    const [salvandoAlertas, setSalvandoAlertas] = useState(false);

    const [cercas, setCercas] = useState<Cerca[]>([]);
    const [selecionada, setSelecionada] = useState<string | null>(null);
    const [edicao, setEdicao] = useState<Edicao | null>(null);
    const [salvandoCerca, setSalvandoCerca] = useState(false);
    const [erroCerca, setErroCerca] = useState<string | null>(null);

    const [eventos, setEventos] = useState<Evento[]>([]);
    const [erroEventos, setErroEventos] = useState(false);
    const [filtro, setFiltro] = useState("");

    const [carregando, setCarregando] = useState(false);
    const [erro, setErro] = useState<string | null>(null);
    const [recarga, setRecarga] = useState(0);

    const area = useRef<HTMLDivElement>(null);
    const mapa = useRef<maplibregl.Map | null>(null);
    const marcadorCentro = useRef<maplibregl.Marker | null>(null);
    const enquadrarAoCarregar = useRef(true);

    // O mapa (camadas e cliques) lê sempre os valores mais novos daqui.
    const cercasRef = useRef(cercas);
    const selecionadaRef = useRef(selecionada);
    const edicaoRef = useRef(edicao);
    const posicaoRef = useRef(posicao);

    cercasRef.current = cercas;
    selecionadaRef.current = selecionada;
    edicaoRef.current = edicao;
    posicaoRef.current = posicao;

    // Resposta que chega depois de trocar de rastreador é descartada.
    const imeiRef = useRef(imei);

    imeiRef.current = imei;

    // O "há X min" dos alertas envelhece sozinho.
    useRelogio(30 * 1000, visivel);

    // --------------------------------------------------------------
    // CARGA
    // --------------------------------------------------------------

    useEffect(() => {
        setSalvo(null);
        setForm(null);
        setCercas([]);
        setEventos([]);
        setSelecionada(null);
        setEdicao(null);
        setErro(null);
        setFiltro("");
        enquadrarAoCarregar.current = true;
    }, [imei]);

    useEffect(() => {
        if (!imei || !conhecido) {
            setCarregando(false);
            return;
        }

        let vivo = true;

        setCarregando(true);

        const config = api.get<ConfigAlertas>(`/api/tracker/${imei}/settings`);
        const lista = api.get<{ geofences: Cerca[] }>(`/api/tracker/${imei}/geofences`);
        const alertas = api.get<{ events: Evento[] }>(`/api/tracker/${imei}/events?limit=${MAX_EVENTOS}`);

        Promise.allSettled([config, lista, alertas]).then(([c, l, a]) => {
            if (!vivo) return;

            if (c.status === "fulfilled" && l.status === "fulfilled") {
                const novo = paraForm(c.value);

                setSalvo(novo);
                // Recarregar não apaga o que o usuário está digitando.
                setForm((atual) => (atual && salvo && !mesmoForm(atual, salvo) ? atual : novo));
                setCercas(Array.isArray(l.value.geofences) ? l.value.geofences : []);
                setErro(null);
            } else {
                const falha = (c.status === "rejected" ? c.reason : (l as PromiseRejectedResult).reason) as Error;

                setErro(falha.message || "Não foi possível carregar os alertas.");
            }

            if (a.status === "fulfilled") {
                setEventos(Array.isArray(a.value.events) ? a.value.events : []);
                setErroEventos(false);
            } else {
                setErroEventos(true);
            }

            setCarregando(false);
        });

        return () => {
            vivo = false;
        };
        // `salvo` é lido só para não sobrescrever o formulário em edição.
    }, [imei, conhecido, recarga]);

    // Alerta novo pelo WebSocket: busca os que faltam.
    useOuvir((a) => {
        if (a.tipo !== "evento" || a.imei !== imei) return;

        const desde = eventos[0]?.createdAt;

        api.get<{ events: Evento[] }>(`/api/tracker/${a.imei}/events?limit=${MAX_EVENTOS}${desde ? `&since=${encodeURIComponent(desde)}` : ""}`)
            .then((r) => {
                if (a.imei !== imeiRef.current) return;

                setEventos((atual) => {
                    const conhecidos = new Set(atual.map((ev) => ev.id));
                    const novos = (r.events || []).filter((ev) => !conhecidos.has(ev.id));

                    return [...novos, ...atual].slice(0, MAX_EVENTOS);
                });
            })
            .catch(() => {
                /* a próxima atualização resolve */
            });
    });

    // --------------------------------------------------------------
    // ALERTAS
    // --------------------------------------------------------------

    function mudar<K extends keyof FormAlertas>(campo: K, valor: FormAlertas[K]) {
        setForm((atual) => (atual ? { ...atual, [campo]: valor } : atual));
    }

    async function salvarAlertas(evento: FormEvent) {
        evento.preventDefault();

        if (!imei || !form) return;

        const limite = Number(form.limite);
        const minutos = Number(form.minutos);

        if (form.velocidade && (!Number.isInteger(limite) || limite < 10 || limite > 250)) {
            return avisar("O limite deve ser entre 10 e 250 km/h.", { tom: "erro", titulo: "Velocidade" });
        }

        if (form.ignicao && (!HHMM.test(form.inicio) || !HHMM.test(form.fim))) {
            return avisar("Informe o horário de início e de fim (ex.: 22:00 e 06:00).", { tom: "erro", titulo: "Ignição" });
        }

        if (form.semComunicacao && (!Number.isInteger(minutos) || minutos < 5 || minutos > 1440)) {
            return avisar("Use de 5 a 1440 minutos.", { tom: "erro", titulo: "Sem comunicação" });
        }

        setSalvandoAlertas(true);

        try {
            const resposta = await api.put<ConfigAlertas>(`/api/tracker/${imei}/settings`, {
                speed: { enabled: form.velocidade, limitKmh: Number.isFinite(limite) && limite > 0 ? limite : 100 },
                ignition: { enabled: form.ignicao, start: form.inicio, end: form.fim },
                offline: { enabled: form.semComunicacao, minutes: Number.isFinite(minutos) && minutos > 0 ? minutos : 30 },
                powerCut: { enabled: form.corte },
            });
            const novo = paraForm(resposta);

            setSalvo(novo);
            setForm(novo);
            avisar("Configurações dos alertas salvas.", { tom: "ok" });
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Erro ao salvar" });
        } finally {
            setSalvandoAlertas(false);
        }
    }

    // --------------------------------------------------------------
    // MAPA
    // --------------------------------------------------------------

    function fonte(id: string) {
        return mapa.current?.getSource(id) as GeoJSONSource | undefined;
    }

    /** Põe os dados atuais nas camadas do mapa. */
    function desenhar() {
        const m = mapa.current;

        if (!m || !m.getSource("cercas")) return;

        const ed = edicaoRef.current;
        const raio = Number(ed?.raio);

        fonte("cercas")?.setData({
            type: "FeatureCollection",
            features: cercasRef.current
                .filter((c) => c.id !== ed?.id)
                .map((c) => ({
                    type: "Feature" as const,
                    properties: { id: c.id, sel: c.id === selecionadaRef.current ? 1 : 0 },
                    geometry: circuloGeo([c.longitude, c.latitude], c.radiusMeters),
                })),
        });

        fonte("edicao")?.setData({
            type: "FeatureCollection",
            features:
                ed?.centro && raio >= RAIO_MIN_M && raio <= RAIO_MAX_M
                    ? [{ type: "Feature" as const, properties: {}, geometry: circuloGeo(ed.centro, raio) }]
                    : [],
        });

        const p = posicaoRef.current;

        fonte("rastreador")?.setData({
            type: "FeatureCollection",
            features: p ? [{ type: "Feature" as const, properties: {}, geometry: { type: "Point" as const, coordinates: p } }] : [],
        });
    }

    /** Camadas próprias (recriadas a cada estilo novo, inclusive ao trocar o tema). */
    function prepararCamadas() {
        const m = mapa.current;

        if (!m) return;

        const vazio = { type: "FeatureCollection" as const, features: [] };

        for (const id of ["cercas", "edicao", "rastreador"]) {
            if (!m.getSource(id)) m.addSource(id, { type: "geojson", data: vazio });
        }

        const primaria = corPrimaria();

        const camadas: maplibregl.LayerSpecification[] = [
            { id: "cercas-area", type: "fill", source: "cercas", paint: { "fill-color": primaria, "fill-opacity": ["case", ["==", ["get", "sel"], 1], 0.3, 0.14] } },
            { id: "cercas-borda", type: "line", source: "cercas", paint: { "line-color": primaria, "line-width": ["case", ["==", ["get", "sel"], 1], 3, 1.5] } },
            { id: "edicao-area", type: "fill", source: "edicao", paint: { "fill-color": primaria, "fill-opacity": 0.25 } },
            { id: "edicao-borda", type: "line", source: "edicao", paint: { "line-color": primaria, "line-width": 2.5, "line-dasharray": [2, 1.5] } },
            { id: "rastreador-ponto", type: "circle", source: "rastreador", paint: { "circle-radius": 7, "circle-color": COR_RASTREADOR, "circle-stroke-width": 2, "circle-stroke-color": "#FFFFFF" } },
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

        // Editando: o clique põe o centro. Senão, escolhe a cerca clicada.
        m.on("click", (evento) => {
            const ed = edicaoRef.current;

            if (ed) {
                setEdicao({ ...ed, centro: [evento.lngLat.lng, evento.lngLat.lat] });
                return;
            }

            const id = m.getLayer("cercas-area")
                ? m.queryRenderedFeatures(evento.point, { layers: ["cercas-area"] })[0]?.properties?.id
                : null;

            if (id) escolherCerca(String(id), false);
        });

        m.on("mouseenter", "cercas-area", () => {
            if (!edicaoRef.current) m.getCanvas().style.cursor = "pointer";
        });
        m.on("mouseleave", "cercas-area", () => {
            if (!edicaoRef.current) m.getCanvas().style.cursor = "";
        });

        return () => {
            marcadorCentro.current?.remove();
            marcadorCentro.current = null;
            mapa.current = null;
            criado.destruir();
        };
        // O mapa nasce uma vez; as funções acima leem os refs.
    }, []);

    // A tela (ou o conteúdo) estava escondida: o MapLibre precisa medir de novo.
    const mostrarConteudo = Boolean(rastreador && conhecido);

    useEffect(() => {
        if (!visivel || !mostrarConteudo) return;

        const quadro = requestAnimationFrame(() => mapa.current?.resize());

        return () => cancelAnimationFrame(quadro);
    }, [visivel, mostrarConteudo]);

    // Dados novos: redesenha e, na primeira carga, enquadra cercas e rastreador.
    useEffect(() => {
        desenhar();

        const m = mapa.current;

        if (!m || carregando || salvo === null || !enquadrarAoCarregar.current) return;

        const pontos: Ponto[] = cercas.flatMap((c) => bordaDa([c.longitude, c.latitude], c.radiusMeters));

        if (posicao) pontos.push(posicao);

        if (pontos.length) {
            enquadrarAoCarregar.current = false;
            enquadrar(m, pontos, false);
        }
        // desenhar() lê os refs.
    }, [cercas, selecionada, edicao, posicao?.[0], posicao?.[1], carregando, salvo]);

    // Editando: marcador arrastável no centro (e o cursor de mira no mapa).
    useEffect(() => {
        const m = mapa.current;

        if (!m) return;

        m.getCanvas().style.cursor = edicao ? "crosshair" : "";

        const centro = edicao?.centro ?? null;

        if (!centro) {
            marcadorCentro.current?.remove();
            marcadorCentro.current = null;
            return;
        }

        if (!marcadorCentro.current) {
            const marcador = new maplibregl.Marker({ color: corPrimaria(), draggable: true }).setLngLat(centro).addTo(m);

            marcador.on("drag", () => {
                const { lng, lat } = marcador.getLngLat();
                const ed = edicaoRef.current;

                if (ed) setEdicao({ ...ed, centro: [lng, lat] });
            });

            marcadorCentro.current = marcador;
        } else {
            marcadorCentro.current.setLngLat(centro);
        }
    }, [edicao?.centro?.[0], edicao?.centro?.[1], edicao !== null]);

    // --------------------------------------------------------------
    // CERCAS
    // --------------------------------------------------------------

    function escolherCerca(id: string | null, voar = true) {
        setSelecionada(id);

        const cerca = cercasRef.current.find((c) => c.id === id);

        if (voar && cerca && mapa.current) {
            enquadrar(mapa.current, bordaDa([cerca.longitude, cerca.latitude], cerca.radiusMeters));
        }
    }

    function novaCerca() {
        setErroCerca(null);
        setSelecionada(null);
        setEdicao({ id: null, nome: "", centro: posicao, raio: "200", entrar: true, sair: true });

        if (posicao && mapa.current) enquadrar(mapa.current, bordaDa(posicao, 200));
    }

    function editarCerca(cerca: Cerca) {
        const centro: Ponto = [cerca.longitude, cerca.latitude];

        setErroCerca(null);
        setSelecionada(cerca.id);
        setEdicao({ id: cerca.id, nome: cerca.name, centro, raio: String(cerca.radiusMeters), entrar: cerca.notifyEnter, sair: cerca.notifyExit });

        if (mapa.current) enquadrar(mapa.current, bordaDa(centro, cerca.radiusMeters));
    }

    function mudarEdicao(parcial: Partial<Edicao>) {
        setEdicao((atual) => (atual ? { ...atual, ...parcial } : atual));
    }

    async function salvarCerca(evento: FormEvent) {
        evento.preventDefault();

        if (!imei || !edicao) return;

        const raio = Number(edicao.raio);

        if (!edicao.nome.trim()) return setErroCerca("Dê um nome para a cerca (ex.: Casa, Trabalho).");
        if (!edicao.centro) return setErroCerca("Clique no mapa para escolher o centro da cerca.");
        if (!Number.isInteger(raio) || raio < RAIO_MIN_M || raio > RAIO_MAX_M) return setErroCerca("O raio deve ficar entre 50 m e 50 km.");
        if (!edicao.entrar && !edicao.sair) return setErroCerca("Escolha avisar ao entrar, ao sair, ou ambos.");

        const corpo = {
            name: edicao.nome.trim(),
            latitude: edicao.centro[1],
            longitude: edicao.centro[0],
            radiusMeters: raio,
            notifyEnter: edicao.entrar,
            notifyExit: edicao.sair,
        };

        setSalvandoCerca(true);
        setErroCerca(null);

        try {
            if (edicao.id) {
                const salva = await api.put<Cerca>(`/api/tracker/${imei}/geofences/${encodeURIComponent(edicao.id)}`, corpo);

                setCercas((lista) => lista.map((c) => (c.id === salva.id ? salva : c)));
                setSelecionada(salva.id);
            } else {
                const salva = await api.post<Cerca>(`/api/tracker/${imei}/geofences`, corpo);

                setCercas((lista) => [...lista, salva]);
                setSelecionada(salva.id);
            }

            setEdicao(null);
            avisar(`Cerca "${corpo.name}" salva.`, { tom: "ok" });
        } catch (falha) {
            setErroCerca((falha as Error).message);
        } finally {
            setSalvandoCerca(false);
        }
    }

    async function apagarCerca(cerca: Cerca) {
        if (!imei) return;

        const sim = await confirmar({ titulo: "Remover cerca", mensagem: `Remover a cerca "${cerca.name}"? Os avisos de entrada e saída dela param.`, confirmar: "Remover", perigo: true });

        if (!sim) return;

        try {
            await api.del(`/api/tracker/${imei}/geofences/${encodeURIComponent(cerca.id)}`);
            setCercas((lista) => lista.filter((c) => c.id !== cerca.id));

            if (selecionada === cerca.id) setSelecionada(null);
            if (edicao?.id === cerca.id) setEdicao(null);
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Erro ao remover" });
        }
    }

    // --------------------------------------------------------------
    // DESENHO
    // --------------------------------------------------------------

    const alterado = Boolean(form && salvo && !mesmoForm(form, salvo));

    function painelAlertas() {
        if (!form) return null;

        return (
            <form className="cartao alertas-config" onSubmit={salvarAlertas}>
                <div className="painel-cabeca">
                    <h2>Alertas do servidor</h2>
                    {alterado && <span className="selo tom-warn">Não salvo</span>}
                    {!podeEditar && <span className="selo tom-neutral"><Icone nome="cadeado" classe="pequeno" /> Só leitura</span>}
                </div>
                {/* fieldset desabilitado trava todos os campos e interruptores. */}
                <fieldset className="alertas-campos" disabled={!podeEditar}>
                <p className="muted pequeno alertas-ajuda">
                    Avaliados pelo servidor a cada posição. Com o Modo Vigilante ligado, chegam como aviso; todos ficam no Histórico, aba Alertas.
                </p>

                <ItemAlerta titulo="Excesso de velocidade" ajuda="Avisa quando passar do limite." ligado={form.velocidade} aoMudar={(v) => mudar("velocidade", v)}>
                    <label>
                        Limite
                        <input inputMode="numeric" maxLength={3} value={form.limite} onChange={(ev) => mudar("limite", ev.target.value.replace(/\D/g, ""))} />
                        km/h
                    </label>
                </ItemAlerta>

                <ItemAlerta titulo="Ignição fora de horário" ajuda="Avisa se a ignição for ligada dentro deste horário (horário de Brasília)." ligado={form.ignicao} aoMudar={(v) => mudar("ignicao", v)}>
                    <label>
                        Das
                        <input type="time" value={form.inicio} onChange={(ev) => mudar("inicio", ev.target.value)} />
                    </label>
                    <label>
                        às
                        <input type="time" value={form.fim} onChange={(ev) => mudar("fim", ev.target.value)} />
                    </label>
                </ItemAlerta>

                <ItemAlerta titulo="Sem comunicação" ajuda="Avisa se o rastreador ficar sem enviar dados." ligado={form.semComunicacao} aoMudar={(v) => mudar("semComunicacao", v)}>
                    <label>
                        Após
                        <input inputMode="numeric" maxLength={4} value={form.minutos} onChange={(ev) => mudar("minutos", ev.target.value.replace(/\D/g, ""))} />
                        minutos
                    </label>
                </ItemAlerta>

                <ItemAlerta
                    titulo="Corte de alimentação"
                    ajuda="Avisa se o rastreador for desligado da bateria do veículo (sinal comum de furto)."
                    ligado={form.corte}
                    aoMudar={(v) => mudar("corte", v)}
                />

                </fieldset>

                {!podeEditar ? (
                    <p className="muted pequeno alertas-ajuda">Sua conta só pode ver os alertas. Para mudar, fale com o administrador.</p>
                ) : (
                <div className="alertas-acoes">
                    {alterado && (
                        <button className="botao secundario" type="button" disabled={salvandoAlertas} onClick={() => salvo && setForm(salvo)}>Desfazer</button>
                    )}
                    <button className="botao" type="submit" disabled={salvandoAlertas || !alterado}>
                        {salvandoAlertas ? <span className="girando pequeno" /> : <Icone nome="ok" classe="pequeno" />} Salvar alertas
                    </button>
                </div>
                )}
            </form>
        );
    }

    function listaCercas() {
        if (!cercas.length) {
            return (
                <div className="cercas-vazio">
                    <p className="muted">Nenhuma cerca criada.</p>
                    <p className="muted pequeno">Crie áreas como casa ou trabalho e seja avisado quando o veículo entrar ou sair.</p>
                </div>
            );
        }

        return (
            <table className="tabela-dados">
                <thead>
                    <tr><th>Cerca</th><th className="num">Raio</th><th>Avisa</th><th className="acoes-linha" /></tr>
                </thead>
                <tbody>
                    {cercas.map((c) => (
                        <tr key={c.id} className={`clicavel ${selecionada === c.id ? "selecionada" : ""}`} onClick={() => escolherCerca(selecionada === c.id ? null : c.id)}>
                            <td><b>{c.name}</b></td>
                            <td className="nowrap num">{formatarRaio(c.radiusMeters)}</td>
                            <td className="nowrap muted">{avisosDa(c)}</td>
                            <td className="acoes-linha">
                                {podeEditar && (
                                    <>
                                        <button className="botao-icone" type="button" title="Editar" onClick={(ev) => { ev.stopPropagation(); editarCerca(c); }}>
                                            <Icone nome="editar" />
                                        </button>
                                        <button className="botao-icone perigo" type="button" title="Remover" onClick={(ev) => { ev.stopPropagation(); void apagarCerca(c); }}>
                                            <Icone nome="apagar" />
                                        </button>
                                    </>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        );
    }

    function editorCerca(ed: Edicao) {
        const raio = Number(ed.raio);

        return (
            <form className="cerca-editor" onSubmit={salvarCerca}>
                <h3>{ed.id ? "Editar cerca" : "Nova cerca"}</h3>
                <p className="muted pequeno">
                    {ed.centro ? "Clique no mapa ou arraste o marcador para mudar o centro." : "Clique no mapa para escolher o centro da cerca."}
                </p>

                <label className="campo">
                    <span>Nome</span>
                    <input maxLength={40} placeholder="ex.: Casa, Trabalho" value={ed.nome} onChange={(ev) => mudarEdicao({ nome: ev.target.value })} />
                </label>

                <div className="campo">
                    <span>Raio</span>
                    <div className="cerca-raios">
                        {RAIOS.map((r) => (
                            <button key={r} type="button" className={`cerca-raio ${raio === r ? "ativo" : ""}`} onClick={() => mudarEdicao({ raio: String(r) })}>
                                {formatarRaio(r)}
                            </button>
                        ))}
                    </div>
                    <div className="cerca-raio-livre">
                        <input inputMode="numeric" aria-label="Raio em metros" value={ed.raio} onChange={(ev) => mudarEdicao({ raio: ev.target.value.replace(/\D/g, "") })} />
                        <span className="muted">metros (50 a 50.000)</span>
                    </div>
                </div>

                <div className="cerca-avisos">
                    <label><input type="checkbox" checked={ed.entrar} onChange={(ev) => mudarEdicao({ entrar: ev.target.checked })} /> Avisar quando entrar</label>
                    <label><input type="checkbox" checked={ed.sair} onChange={(ev) => mudarEdicao({ sair: ev.target.checked })} /> Avisar quando sair</label>
                </div>

                {ed.centro && <p className="mono-pequeno muted">Centro: {ed.centro[1].toFixed(5)}, {ed.centro[0].toFixed(5)}</p>}
                {erroCerca && <p className="aviso erro">{erroCerca}</p>}

                <div className="cerca-editor-acoes">
                    <button className="botao secundario" type="button" disabled={salvandoCerca} onClick={() => { setEdicao(null); setErroCerca(null); }}>Cancelar</button>
                    <button className="botao" type="submit" disabled={salvandoCerca}>
                        {salvandoCerca && <span className="girando pequeno" />} Salvar cerca
                    </button>
                </div>
            </form>
        );
    }

    const tipos = [...new Set(eventos.map((ev) => ev.type))];
    const filtrados = filtro ? eventos.filter((ev) => ev.type === filtro) : eventos;

    function tabelaEventos() {
        if (erroEventos) return <p className="aviso erro">Não foi possível carregar os alertas do servidor.</p>;
        if (!filtrados.length) return <p className="muted alertas-vazio">{filtro ? "Nenhum alerta deste tipo." : "Nenhum alerta registrado ainda."}</p>;

        return (
            <div className="tabela-rolagem alertas-tabela">
                <table className="tabela-dados">
                    <thead>
                        <tr><th>Horário</th><th>Tipo</th><th>Alerta</th><th className="acoes-linha">Local</th></tr>
                    </thead>
                    <tbody>
                        {filtrados.map((ev) => {
                            const aparencia = aparenciaEvento(ev);
                            const comPosicao = typeof ev.latitude === "number" && typeof ev.longitude === "number";

                            return (
                                <tr key={ev.id}>
                                    <td className="nowrap">
                                        <b>{dataHora(ev.createdAt)}</b>
                                        <div className="muted pequeno">{formatarHaQuanto(ev.createdAt)}</div>
                                    </td>
                                    <td className="nowrap">
                                        <span className="alertas-tipo" style={{ color: aparencia.cor }}>
                                            <Icone nome={aparencia.icone} classe="pequeno" /> {aparencia.rotulo}
                                        </span>
                                    </td>
                                    <td>
                                        <b>{ev.title}</b>
                                        {ev.message && <div className="muted pequeno">{ev.message}</div>}
                                    </td>
                                    <td className="acoes-linha">
                                        {comPosicao ? (
                                            <a className="botao-icone" href={googleMaps(ev.latitude as number, ev.longitude as number)} target="_blank" rel="noopener" title="Abrir no Google Maps">
                                                <Icone nome="externo" />
                                            </a>
                                        ) : (
                                            <span className="muted">—</span>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        );
    }

    let corpo;

    if (!rastreador) {
        corpo = (
            <div className="cartao vazio">
                <div className="avatar grande"><Icone nome="alertas" /></div>
                <h3>Nenhum rastreador na sua lista</h3>
                <p className="muted">Adicione um rastreador no Início para configurar os alertas e as cercas virtuais.</p>
                <a className="botao" href="#/inicio">Ir para o Início</a>
            </div>
        );
    } else if (!conhecido) {
        corpo = <p className="aviso info">Este IMEI ({rastreador.imeiExibicao}) ainda não se comunicou com o servidor. Os alertas e as cercas ficam disponíveis assim que o rastreador se conectar.</p>;
    }

    return (
        <>
            <div className="tela-cabecalho">
                <div>
                    <h1>Alertas e cercas</h1>
                    <p className="muted">O que o servidor vigia em cada rastreador e as áreas que avisam na entrada e na saída.</p>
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
                {erro && (
                    <div className="aviso erro alertas-falha">
                        <span>{erro}</span>
                        <button className="link" type="button" onClick={() => setRecarga((r) => r + 1)}>Tentar novamente</button>
                    </div>
                )}

                <div className="alertas-grade">
                    <div className="alertas-coluna">
                        {form ? painelAlertas() : carregando ? <div className="cartao alertas-config"><div className="girando" /></div> : null}
                    </div>

                    <section className="cartao cercas">
                        <div className="painel-cabeca cercas-cabeca">
                            <h2>Cercas virtuais <span className="contador">{cercas.length} de {MAX_CERCAS}</span></h2>
                            {podeEditar && (
                                <button className="botao compacto" type="button" disabled={Boolean(edicao) || cercas.length >= MAX_CERCAS || salvo === null} onClick={novaCerca}>
                                    <Icone nome="mais" classe="pequeno" /> Nova cerca
                                </button>
                            )}
                        </div>
                        <div className="cercas-corpo">
                            <div className="cercas-lista">{edicao ? editorCerca(edicao) : listaCercas()}</div>
                            <div className="cercas-mapa">
                                {/* className fixo: o MapLibre põe classes próprias neste elemento. */}
                                <div ref={area} className="mapa" />
                                <div className="cercas-legenda">
                                    <span><i className="bola" style={{ background: COR_RASTREADOR }} /> Rastreador</span>
                                    <span><i className="quadro" /> Cerca</span>
                                    {edicao && <b className="cercas-dica">Clique no mapa para posicionar o centro</b>}
                                </div>
                            </div>
                        </div>
                    </section>
                </div>

                <section className="cartao alertas-recentes">
                    <div className="painel-cabeca">
                        <h2>Alertas recentes <span className="contador">{filtrados.length}</span></h2>
                        <select className="seletor-tela alertas-filtro" aria-label="Filtrar por tipo" value={filtro} onChange={(ev) => setFiltro(ev.target.value)}>
                            <option value="">Todos os tipos</option>
                            {tipos.map((t) => <option key={t} value={t}>{rotuloAlerta(t, aparenciaEvento({ type: t }).rotulo)}</option>)}
                        </select>
                    </div>
                    <p className="muted pequeno alertas-ajuda">Os {MAX_EVENTOS} mais recentes, chegando na hora. Os mais antigos ficam no Histórico, dia a dia.</p>
                    {tabelaEventos()}
                </section>
            </div>
        </>
    );
}
