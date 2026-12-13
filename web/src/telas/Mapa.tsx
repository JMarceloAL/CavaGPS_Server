// web/src/telas/Mapa.tsx
//
// Tela Mapa (MapScreen do app, sem as funções SMS), em layout de painel
// web: lista dos rastreadores à esquerda (recolhível: o mapa ocupa o
// espaço; a escolha fica salva no navegador), barra de ferramentas em cima,
// o mapa no meio e a ficha como barra fixa embaixo do mapa (no celular,
// a ficha vira a barra recolhível do app e a lista some: troca-se pelo
// seletor).
//   - todos os rastreadores da lista no mapa; o selecionado em destaque;
//   - ficha de informações (TrackerInfoSheet): situação, velocidade,
//     satélites, direção, ignição, bateria, sinal...;
//   - Tempo Real: a câmera segue o rastreador e a trilha é desenhada
//     (começa pela rota em andamento, se houver);
//   - Vigilante: avisa movimento e alertas (ver vigilante.ts);
//   - recentralizar e abrir no Google Maps.
//
// Mapa: MapLibre GL JS (ver mapa/base.ts). Esta tela inteira é
// carregada só na primeira vez que abre (React.lazy no App.tsx).

import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { avisar, useRelogio } from "../componentes/ui";
import { doServidor, lerEstado, selecionado, selecionar, useEstado, useOuvir } from "../estado";
import { Icone, type NomeIcone } from "../icones";
import { corPrimaria, criarMapa, distanciaM, maplibregl, temPosicao, ZOOM_RASTREADOR, type Ponto } from "../mapa/base";
import {
    dataDoServidor,
    emMovimento,
    formatarDistancia,
    formatarHaQuanto,
    formatarHora,
    montarSelos,
    pontoCardeal,
    situacaoDe,
} from "../status";
import type { Gps, Rastreador } from "../tipos";
import { desligarVigilante, ligarVigilante, notificacaoDisponivel, useVigilante, vigilanteAtivo } from "../vigilante";

// Pontos mais próximos que isso não entram na trilha (oscilação do GPS).
const DISTANCIA_MINIMA_TRILHA_M = 3;

interface TempoReal {
    id: string;
    imei: string;
    pontos: Ponto[];
    km: number;
}

const MOBILE = "(max-width: 899px)";

// Lista da esquerda aberta ou recolhida (fica salvo no navegador).
const CHAVE_LISTA = "cc_mapa_lista";

function lerListaAberta() {
    try {
        return localStorage.getItem(CHAVE_LISTA) !== "fechada";
    } catch {
        return true;
    }
}

// ------------------------------------------------------------------
// FICHA DE INFORMAÇÕES
// ------------------------------------------------------------------

function Ficha({ rastreador, tempoReal, aberta, alternar }: {
    rastreador: Rastreador | null;
    tempoReal: TempoReal | null;
    aberta: boolean;
    alternar: () => void;
}) {
    const e = useEstado();

    if (!rastreador) {
        return <aside className="ficha oculto" />;
    }

    const dados = doServidor(rastreador, e);

    if (!dados) {
        return (
            <aside className={`ficha ${aberta ? "" : "fechada"}`}>
                <button className="ficha-topo" type="button" onClick={alternar}>
                    <span className="ficha-nome">{rastreador.nome}</span>
                    <span className="selo tom-neutral">Sem dados</span>
                </button>
                <div className="ficha-corpo">
                    <p className="muted">Este IMEI ({rastreador.imeiExibicao}) ainda não se comunicou com o servidor. Confira se o número está certo e se o rastreador está ligado.</p>
                </div>
            </aside>
        );
    }

    const gps = dados.gps;
    const status = dados.deviceStatus || {};
    const situacao = situacaoDe(dados);

    const posicaoEm = dataDoServidor(gps?.dataUTC) || dados.lastSeen;
    const velocidade = Math.round(Number(gps?.velocidade || 0));

    const blocos: { icone: NomeIcone; rotulo: string; valor: string }[] = [];

    if (tempoReal?.id === rastreador.id) {
        blocos.push({ icone: "viagem", rotulo: "Viagem", valor: formatarDistancia(tempoReal.km) });
    }

    if (typeof gps?.satelites === "number") {
        blocos.push({ icone: "satelite", rotulo: "Satélites", valor: String(gps.satelites) });
    }

    if (gps?.curso !== undefined && Number.isFinite(Number(gps.curso))) {
        blocos.push({ icone: "direcao", rotulo: "Direção", valor: `${pontoCardeal(Number(gps.curso))} · ${Math.round(gps.curso)}°` });
    }

    blocos.push({ icone: "online", rotulo: "Comunicação", valor: formatarHaQuanto(dados.lastSeen) });
    blocos.push({
        icone: "relogio",
        rotulo: formatarHora(posicaoEm) ? `Posição · ${formatarHora(posicaoEm)}` : "Posição",
        valor: formatarHaQuanto(posicaoEm),
    });

    const selos = montarSelos(dados.online, dados.lastSeen, status, undefined).filter((selo) => selo.chave !== "online");

    return (
        <aside className={`ficha ${aberta ? "" : "fechada"}`}>
            <button className="ficha-topo" type="button" aria-expanded={aberta} onClick={alternar}>
                <span className="ficha-nome">{rastreador.nome}</span>
                <span className={`selo tom-${situacao.tom}`}>{situacao.rotulo}</span>
                <span className="ficha-velocidade"><b>{velocidade}</b> km/h</span>
                <span className={`girar ${aberta ? "aberto" : ""}`}><Icone nome="abaixo" /></span>
            </button>
            <div className="ficha-corpo">
                <p className="muted ficha-atualizado">Posição {formatarHaQuanto(posicaoEm)}</p>
                <div className="ficha-blocos">
                    {blocos.map((b) => (
                        <div key={b.rotulo} className="ficha-bloco">
                            <span className="muted"><Icone nome={b.icone} classe="pequeno" /> {b.rotulo}</span>
                            <b>{b.valor}</b>
                        </div>
                    ))}
                </div>
                {selos.length > 0 && (
                    <div className="selos">
                        {selos.map((selo) => (
                            <span key={selo.chave} className={`selo tom-${selo.tom}`}><Icone nome={selo.icone} classe="pequeno" />{selo.rotulo}</span>
                        ))}
                    </div>
                )}
                {temPosicao(gps) ? (
                    <p className="ficha-coordenadas muted">{gps.latitude.toFixed(6)}, {gps.longitude.toFixed(6)}</p>
                ) : (
                    <p className="muted">Ainda sem posição de GPS.</p>
                )}
            </div>
        </aside>
    );
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export default function Mapa({ visivel }: { visivel: boolean }) {
    const e = useEstado();
    const vigilante = useVigilante();
    const ativo = selecionado(e);

    const area = useRef<HTMLDivElement>(null);
    const mapa = useRef<maplibregl.Map | null>(null);
    const carregado = useRef(false);

    /** id do rastreador -> { marcador, elemento } */
    const marcadores = useRef(new Map<string, { marcador: maplibregl.Marker; elemento: HTMLDivElement }>());

    // A câmera acompanha o selecionado até o usuário arrastar o mapa.
    const [seguir, setSeguirEstado] = useState(true);
    const seguirRef = useRef(true);

    // Trilha do Tempo Real: o ref é a fonte (os pontos chegam pelo
    // WebSocket); o estado só faz a tela redesenhar (km, botão ligado).
    const tempoRealRef = useRef<TempoReal | null>(null);
    const [tempoReal, setTempoRealEstado] = useState<TempoReal | null>(null);

    const [fichaAberta, setFichaAberta] = useState(true);
    const [listaAberta, setListaAberta] = useState(lerListaAberta);
    const [buscaLista, setBuscaLista] = useState("");
    const [erroMapa, setErroMapa] = useState<string | null>(null);

    const visivelRef = useRef(visivel);

    visivelRef.current = visivel;

    // "há X min" envelhece sozinho.
    useRelogio(15 * 1000, visivel);

    function setSeguir(valor: boolean) {
        seguirRef.current = valor;
        setSeguirEstado(valor);
    }

    function publicarTempoReal(valor: TempoReal | null) {
        tempoRealRef.current = valor;
        setTempoRealEstado(valor ? { ...valor } : null);
        desenharTrilha();
    }

    // --------------------------------------------------------------
    // CÂMERA
    // --------------------------------------------------------------

    function centralizar(animado: boolean) {
        const gps = doServidor(selecionado())?.gps;

        if (!mapa.current || !temPosicao(gps)) {
            return;
        }

        const centro: Ponto = [gps.longitude, gps.latitude];
        const zoom = Math.max(mapa.current.getZoom(), ZOOM_RASTREADOR);

        if (animado) {
            mapa.current.flyTo({ center: centro, zoom, speed: 1.6 });
        } else {
            mapa.current.jumpTo({ center: centro, zoom });
        }
    }

    /** Sem rastreador selecionado com posição: mostra todos. */
    function enquadrarTodos() {
        const atual = lerEstado();
        const pontos = atual.rastreadores
            .map((r) => doServidor(r, atual)?.gps)
            .filter(temPosicao)
            .map((gps): Ponto => [gps.longitude, gps.latitude]);

        if (!mapa.current || pontos.length === 0) {
            return;
        }

        if (pontos.length === 1) {
            mapa.current.jumpTo({ center: pontos[0], zoom: ZOOM_RASTREADOR });
            return;
        }

        const limites = new maplibregl.LngLatBounds(pontos[0], pontos[0]);

        pontos.forEach((p) => limites.extend(p));
        mapa.current.fitBounds(limites, { padding: 80, maxZoom: ZOOM_RASTREADOR, duration: 0 });
    }

    // --------------------------------------------------------------
    // MARCADORES
    // --------------------------------------------------------------

    function desenharMarcadores() {
        if (!mapa.current || !carregado.current) {
            return;
        }

        const atual = lerEstado();
        const idAtivo = selecionado(atual)?.id;
        const vistos = new Set<string>();

        for (const rastreador of atual.rastreadores) {
            const dados = doServidor(rastreador, atual);
            const gps = dados?.gps;

            if (!dados || !temPosicao(gps)) {
                continue;
            }

            vistos.add(rastreador.id);

            let item = marcadores.current.get(rastreador.id);

            if (!item) {
                const elemento = document.createElement("div");

                elemento.className = "marcador";
                elemento.innerHTML = '<div class="marcador-ponto"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 19 20 12 16 5 20z"/></svg></div><span class="marcador-nome"></span>';
                elemento.addEventListener("click", (evento) => {
                    evento.stopPropagation();
                    selecionar(rastreador.id);
                });

                const marcador = new maplibregl.Marker({ element: elemento, anchor: "center" })
                    .setLngLat([gps.longitude, gps.latitude])
                    .addTo(mapa.current);

                item = { marcador, elemento };
                marcadores.current.set(rastreador.id, item);
            }

            const movendo = emMovimento(dados);
            const curso = Number(gps.curso);

            item.marcador.setLngLat([gps.longitude, gps.latitude]);
            item.elemento.classList.toggle("ativo", idAtivo === rastreador.id);
            item.elemento.classList.toggle("offline", !dados.online);
            item.elemento.classList.toggle("movendo", movendo && Number.isFinite(curso));
            item.elemento.querySelector(".marcador-nome")!.textContent = rastreador.nome;
            item.elemento.querySelector("svg")!.style.transform = `rotate(${Number.isFinite(curso) ? curso : 0}deg)`;
            item.elemento.style.zIndex = idAtivo === rastreador.id ? "2" : "1";
        }

        for (const [id, item] of marcadores.current) {
            if (!vistos.has(id)) {
                item.marcador.remove();
                marcadores.current.delete(id);
            }
        }
    }

    // --------------------------------------------------------------
    // TRILHA DO TEMPO REAL
    // --------------------------------------------------------------

    function desenharTrilha() {
        const fonte = mapa.current?.getSource("trilha") as GeoJSONSource | undefined;

        fonte?.setData({
            type: "Feature",
            properties: {},
            geometry: { type: "LineString", coordinates: tempoRealRef.current?.pontos || [] },
        });
    }

    function prepararCamadas() {
        const m = mapa.current;

        if (!m) return;

        if (!m.getSource("trilha")) {
            m.addSource("trilha", {
                type: "geojson",
                data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [] } },
            });
        }

        if (!m.getLayer("trilha-linha")) {
            m.addLayer({
                id: "trilha-linha",
                type: "line",
                source: "trilha",
                layout: { "line-join": "round", "line-cap": "round" },
                paint: { "line-color": corPrimaria(), "line-width": 5, "line-opacity": 0.85 },
            });
        }

        desenharTrilha();
    }

    /** Junta o ponto à trilha. Devolve true se entrou. */
    function adicionarPontoTrilha(gps: Partial<Gps>) {
        const trilha = tempoRealRef.current;

        if (!trilha || !temPosicao(gps)) {
            return false;
        }

        const ponto: Ponto = [gps.longitude, gps.latitude];
        const ultimo = trilha.pontos[trilha.pontos.length - 1];

        if (ultimo) {
            const distancia = distanciaM(ultimo, ponto);

            if (distancia < DISTANCIA_MINIMA_TRILHA_M) {
                return false;
            }

            trilha.km += distancia / 1000;
        }

        trilha.pontos.push(ponto);

        return true;
    }

    async function ligarTempoReal(rastreador: Rastreador) {
        const dados = doServidor(rastreador);

        if (!dados || !temPosicao(dados.gps)) {
            avisar("Este rastreador ainda não mandou nenhuma posição para o servidor.", { tom: "erro" });
            return;
        }

        tempoRealRef.current = { id: rastreador.id, imei: rastreador.imei, pontos: [], km: 0 };
        setSeguir(true);

        // Rota em andamento: a trilha já começa com o trajeto feito até aqui.
        const rotaId = dados.movement?.moving ? dados.movement.routeId : null;

        if (rotaId) {
            try {
                const rota = await api.get<{ points?: Gps[] }>(`/api/tracker/${rastreador.imei}/routes/${encodeURIComponent(rotaId)}`);

                for (const ponto of rota.points || []) {
                    adicionarPontoTrilha(ponto);
                }
            } catch {
                /* começa só da posição atual */
            }
        }

        adicionarPontoTrilha(dados.gps);
        publicarTempoReal(tempoRealRef.current);
        centralizar(true);
    }

    // --------------------------------------------------------------
    // CICLO DE VIDA DO MAPA
    // --------------------------------------------------------------

    useEffect(() => {
        if (!area.current) return;

        let criado: ReturnType<typeof criarMapa>;

        try {
            // A trilha é recriada em "style.load" (inclusive ao trocar o
            // tema), já com a cor do tema novo.
            criado = criarMapa(area.current);
        } catch (erro) {
            setErroMapa((erro as Error).message);
            return;
        }

        const m = criado.mapa;

        mapa.current = m;

        m.on("style.load", prepararCamadas);

        // Arrastar o mapa solta a câmera (como no app); "Centralizar" volta.
        m.on("dragstart", () => {
            if (seguirRef.current) {
                setSeguir(false);
            }
        });

        m.once("load", () => {
            carregado.current = true;
            desenharMarcadores();

            if (temPosicao(doServidor(selecionado())?.gps)) {
                centralizar(false);
            } else {
                enquadrarTodos();
            }
        });

        return () => {
            marcadores.current.clear();
            carregado.current = false;
            mapa.current = null;
            criado.destruir();
        };
        // O mapa nasce uma vez; as funções acima leem o estado atual.
    }, []);

    // Dados novos: posições e destaque dos marcadores.
    useEffect(() => {
        desenharMarcadores();
    }, [e.rastreadores, e.servidor, e.selecionadoId]);

    // A tela estava escondida: o MapLibre precisa medir de novo.
    useEffect(() => {
        if (!visivel || !mapa.current) return;

        const quadro = requestAnimationFrame(() => {
            mapa.current?.resize();

            if (seguirRef.current) {
                centralizar(false);
            }
        });

        return () => cancelAnimationFrame(quadro);
    }, [visivel]);

    useOuvir((acontecimento) => {
        if (acontecimento.tipo === "selecao") {
            // Tempo Real de outro rastreador desliga ao trocar (como no app).
            if (tempoRealRef.current && tempoRealRef.current.id !== acontecimento.id) {
                publicarTempoReal(null);
            }

            setSeguir(true);

            if (visivelRef.current) {
                centralizar(true);
            }
        }

        if (acontecimento.tipo === "posicao" && tempoRealRef.current?.imei === acontecimento.imei) {
            if (adicionarPontoTrilha(acontecimento.gps)) {
                publicarTempoReal(tempoRealRef.current);
            }

            const gps = acontecimento.gps;

            if (seguirRef.current && visivelRef.current && temPosicao(gps)) {
                mapa.current?.easeTo({ center: [gps.longitude, gps.latitude], duration: 800 });
            }
        }

        if (acontecimento.tipo === "lista" && tempoRealRef.current && !lerEstado().rastreadores.some((r) => r.id === tempoRealRef.current!.id)) {
            publicarTempoReal(null);
        }
    });

    // --------------------------------------------------------------
    // AÇÕES DA BARRA
    // --------------------------------------------------------------

    function alternarTempoReal() {
        if (!ativo) return;

        if (tempoRealRef.current?.id === ativo.id) {
            publicarTempoReal(null);
        } else {
            ligarTempoReal(ativo);
        }
    }

    async function alternarVigilante() {
        if (!ativo) return;

        if (vigilanteAtivo()?.id === ativo.id) {
            desligarVigilante();
            avisar("Modo Vigilante desligado.", { tom: "info" });
            return;
        }

        await ligarVigilante(ativo);

        const semNotificacao = !notificacaoDisponivel()
            ? " As notificações do navegador só funcionam em HTTPS ou em localhost; aqui o aviso aparece na página, com som."
            : Notification.permission !== "granted"
                ? " As notificações do navegador estão bloqueadas; o aviso aparece na página, com som."
                : "";

        avisar(
            `Você será avisado se ${ativo.nome} se mover ou gerar um alerta, enquanto esta página estiver aberta.${semNotificacao}`,
            { tom: "ok", titulo: "Modo Vigilante ligado", duracaoMs: 8000 }
        );
    }

    function abrirNoGoogleMaps() {
        const gps = doServidor(ativo)?.gps;

        if (!temPosicao(gps)) {
            avisar("Sem posição para abrir.", { tom: "erro" });
            return;
        }

        window.open(`https://www.google.com/maps/search/?api=1&query=${gps.latitude},${gps.longitude}`, "_blank", "noopener");
    }

    // --------------------------------------------------------------
    // DESENHO
    // --------------------------------------------------------------

    function alternarLista() {
        const nova = !listaAberta;

        setListaAberta(nova);

        try {
            localStorage.setItem(CHAVE_LISTA, nova ? "aberta" : "fechada");
        } catch {
            /* ignora */
        }
    }

    const termo = buscaLista.trim().toLowerCase();
    const visiveis = e.rastreadores.filter((r) => !termo || r.nome.toLowerCase().includes(termo) || r.imeiExibicao.includes(termo));

    return (
        <div className={`mapa-layout ${listaAberta ? "" : "lista-fechada"}`}>
            {/* Recolhida, a lista sai da ordem do Tab (inert). */}
            <aside className="mapa-lista" inert={!listaAberta} aria-hidden={!listaAberta}>
                <div className="mapa-lista-topo">
                    <div className="mapa-lista-cabeca">
                        <h2>Rastreadores <span className="contador">{e.rastreadores.length}</span></h2>
                        <button className="botao-icone" type="button" title="Recolher a lista" aria-label="Recolher a lista de rastreadores" onClick={alternarLista}>
                            <Icone nome="esquerda" />
                        </button>
                    </div>
                    <label className="busca">
                        <Icone nome="busca" classe="pequeno" />
                        <input type="search" placeholder="Buscar" aria-label="Buscar rastreador" value={buscaLista} onChange={(ev) => setBuscaLista(ev.target.value)} />
                    </label>
                </div>
                <div className="mapa-lista-itens">
                    {visiveis.length === 0 ? (
                        <p className="muted lista-vazia">{e.rastreadores.length ? "Nenhum rastreador encontrado." : "Nenhum rastreador na sua lista."}</p>
                    ) : (
                        visiveis.map((r) => {
                            const dados = doServidor(r, e);
                            const situacao = situacaoDe(dados);
                            const velocidade = dados?.gps ? `${Math.round(Number(dados.gps.velocidade || 0))} km/h` : "";

                            return (
                                <button key={r.id} className={`lista-item ${ativo?.id === r.id ? "ativo" : ""}`} type="button" onClick={() => selecionar(r.id)}>
                                    <span className={`lista-ponto tom-${situacao.tom}`} />
                                    <span className="lista-texto">
                                        <b>{r.nome}</b>
                                        <small className="muted">{situacao.rotulo}{dados ? ` · ${formatarHaQuanto(dados.lastSeen)}` : ""}</small>
                                    </span>
                                    <span className="lista-velocidade muted">{velocidade}</span>
                                </button>
                            );
                        })
                    )}
                </div>
            </aside>

            <div className="mapa-centro">
                <div className="mapa-ferramentas">
                    {!listaAberta && (
                        <button className="botao secundario compacto so-lista-mapa" type="button" title="Mostrar a lista de rastreadores" onClick={alternarLista}>
                            <Icone nome="direita" classe="pequeno" /> Rastreadores <span className="contador">{e.rastreadores.length}</span>
                        </button>
                    )}
                    <select className="so-celular-mapa" aria-label="Rastreador" value={ativo?.id ?? ""} disabled={e.rastreadores.length === 0} onChange={(ev) => selecionar(ev.target.value)}>
                        {e.rastreadores.map((r) => <option key={r.id} value={r.id}>{r.nome}</option>)}
                    </select>
                    <button
                        className={`botao secundario compacto alternador ${ativo && tempoReal?.id === ativo.id ? "ligado" : ""}`}
                        type="button"
                        title="Acompanhar ao vivo e desenhar o trajeto"
                        disabled={!ativo}
                        onClick={alternarTempoReal}
                    >
                        <Icone nome="tempoReal" classe="pequeno" /><span>Tempo Real</span>
                    </button>
                    <button
                        className={`botao secundario compacto alternador ${ativo && vigilante?.id === ativo.id ? "ligado" : ""}`}
                        type="button"
                        title="Avisar movimento e alertas"
                        disabled={!ativo}
                        onClick={alternarVigilante}
                    >
                        <Icone nome="vigilante" classe="pequeno" /><span>Vigilante</span>
                    </button>
                    <span className="espaco" />
                    <button
                        className={`botao secundario compacto ${seguir ? "" : "destaque"}`}
                        type="button"
                        title="Centralizar no rastreador"
                        onClick={() => {
                            setSeguir(true);
                            centralizar(true);
                        }}
                    >
                        <Icone nome="recentralizar" classe="pequeno" /><span>Centralizar</span>
                    </button>
                    <button className="botao secundario compacto" type="button" title="Abrir no Google Maps" onClick={abrirNoGoogleMaps}>
                        <Icone nome="externo" classe="pequeno" /><span>Google Maps</span>
                    </button>
                </div>

                <div className="mapa-area">
                    {/* className fixo: o MapLibre põe classes próprias neste elemento. */}
                    <div ref={area} className="mapa" />

                    {erroMapa && <p className="aviso erro mapa-erro">Não consegui carregar o mapa: {erroMapa}</p>}

                    {e.rastreadores.length === 0 && (
                        <div className="mapa-vazio cartao">
                            <p>Nenhum rastreador na sua lista.</p>
                            <a className="botao compacto" href="#/inicio">Adicionar rastreador</a>
                        </div>
                    )}
                </div>

                <Ficha
                    rastreador={ativo}
                    tempoReal={tempoReal}
                    aberta={fichaAberta}
                    alternar={() => {
                        // Recolher a ficha só faz sentido no celular (barra por cima do mapa).
                        if (window.matchMedia(MOBILE).matches) setFichaAberta((a) => !a);
                    }}
                />
            </div>
        </div>
    );
}
