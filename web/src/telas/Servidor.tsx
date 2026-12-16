// web/src/telas/Servidor.tsx
//
// Tela Servidor do painel (só perfil admin, #/servidor): o antigo
// monitor junto com a administração do rastreador, em abas:
//   Rastreadores  todos os IMEIs que o servidor conhece, ao vivo
//   Aparelho      estado e configuração lidos do J16, envio de comandos
//                 (catálogo completo) e o histórico, com os automáticos
//   Pacotes       contagem por protocolo e códigos de alarme
//   Log bruto     hex de um dia (data/raw/)
//   Eventos       mensagens do WebSocket chegando
//   Terminal      o console do servidor
//   Configuração  chave da API, chave do MapTiler e portas (.env;
//                 ver ServidorConfig.tsx)
//   Conectar app  QR que configura o aplicativo (URL da API, chave e
//                 rastreadores; ver ServidorConectarApp.tsx)
// Dados de /admin/api (exigirAdmin). Mensagens e terminal chegam pelo
// WebSocket do painel (estado.ts). A tela fica montada desde que o
// painel abre (App.tsx), então eventos e terminal vão sendo guardados.

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { pedir } from "../api";
import { confirmar } from "../componentes/ui";
import { useEstado, useOuvir } from "../estado";
import { formatarHaQuanto } from "../status";
import { ConectarApp } from "./ServidorConectarApp";
import { ConfigDoServidor } from "./ServidorConfig";
import type { Comando, DadosServidor, DefinicaoComando, Tom } from "../tipos";

const ATUALIZACAO_MS = 5000;
const MAX_EVENTOS = 300;
const MAX_LINHAS_TERMINAL = 500;

// O histórico tem as consultas automáticas do servidor (centenas por
// semana): por padrão só os mais recentes.
const COMANDOS_VISIVEIS = 30;

type Aba = "rastreadores" | "aparelho" | "pacotes" | "log" | "eventos" | "terminal" | "config" | "app";

const ABAS: [Aba, string][] = [
    ["rastreadores", "Rastreadores"],
    ["aparelho", "Aparelho e comandos"],
    ["pacotes", "Pacotes"],
    ["log", "Log bruto"],
    ["eventos", "Eventos"],
    ["terminal", "Terminal"],
    ["config", "Configuração"],
    ["app", "Conectar app"],
];

const GRUPOS: Record<DefinicaoComando["grupo"], string> = { consulta: "Consultas", configuracao: "Configuração", controle: "Controle" };

const STATUS: Record<string, [string, Tom]> = {
    PENDENTE: ["Na fila", "info"],
    ENVIADO: ["Aguardando resposta", "warn"],
    RESPONDIDO: ["Respondido", "ok"],
    SEM_RESPOSTA: ["Sem resposta", "danger"],
    EXPIRADO: ["Expirado", "neutral"],
    CANCELADO: ["Cancelado", "neutral"],
};

const TOM_EVENTO: Record<string, Tom> = {
    LOCATION: "ok",
    STATUS: "info",
    MOVEMENT: "warn",
    EVENT: "danger",
    ALARM: "danger",
    COMMAND: "info",
    CONECTADO: "neutral",
};

interface Pacotes {
    protocolos: { protocolo: string; tipo: string; total: number; crcInvalido?: number; ultimoEm?: string; ultimoHex?: string }[];
    alarmes: { codigo: string; nome?: string; conhecido?: boolean; descricao?: string; total: number; ultimoEm?: string; ultimoHex?: string }[];
}

interface LogBruto {
    total: number;
    linhas: { horario: string; direcao: string; hex: string; nota?: string }[];
}

// ------------------------------------------------------------------
// UTILIDADES
// ------------------------------------------------------------------

/** Pedido à API da administração (/admin/api). */
function admin<T>(caminho: string, metodo = "GET", corpo?: unknown) {
    return pedir<T>(metodo, `/admin/api${caminho}`, corpo);
}

function dataHora(valor: string | undefined) {
    if (!valor) return "—";

    const d = new Date(valor);

    return Number.isNaN(d.getTime()) ? String(valor) : d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

function hora(valor?: string | number) {
    const d = valor ? new Date(valor) : new Date();

    return Number.isNaN(d.getTime()) ? String(valor || "") : d.toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

function hojeBrasilia() {
    return new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

function simNao(valor: boolean | undefined, sim = "Ligado", nao = "Desligado") {
    if (valor === true) return sim;
    if (valor === false) return nao;
    return "—";
}

function Selo({ texto, tom }: { texto: string; tom: Tom }) {
    return <span className={`selo tom-${tom}`}>{texto}</span>;
}

function Vazio({ texto }: { texto: string }) {
    return <div className="vazio-linha">{texto}</div>;
}

type LinhaKv = [rotulo: string, valor: string | number | null | undefined, detalhe?: string | null];

function ListaKv({ linhas }: { linhas: LinhaKv[] }) {
    return (
        <dl className="kv">
            {linhas.map(([rotulo, valor, detalhe]) => (
                <Fragment key={rotulo}>
                    <dt>{rotulo}</dt>
                    <dd>
                        {valor === null || valor === undefined || valor === "" ? "—" : String(valor)}
                        {detalhe ? <small>{`  ${detalhe}`}</small> : null}
                    </dd>
                </Fragment>
            ))}
        </dl>
    );
}

function Tabela({ cabecalhos, children }: { cabecalhos: string[]; children: ReactNode }) {
    return (
        <div className="tabela">
            <table>
                <thead><tr>{cabecalhos.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
                <tbody>{children}</tbody>
            </table>
        </div>
    );
}

// ------------------------------------------------------------------
// APARELHO E CONFIGURAÇÃO
// ------------------------------------------------------------------

function linhasAparelho(t: DadosServidor): LinhaKv[] {
    const s = t.deviceStatus || {};
    const c = t.deviceConfig || {};

    const linhas: LinhaKv[] = [
        ["Última comunicação", dataHora(t.lastSeen)],
        ["Última posição", t.gps ? `${t.gps.latitude.toFixed(6)}, ${t.gps.longitude.toFixed(6)}` : null,
            t.gps ? `${t.gps.velocidade} km/h · ${t.gps.satelites} sat.` : null],
        ["Bateria interna",
            s.batteryVolts !== undefined ? `${s.batteryVolts.toFixed(2)} V · ${s.batteryPercent}%` : null,
            (s.batteryOnly ? '"Only battery" · ' : "") + (s.batteryUpdatedAt ? `STATUS# ${hora(s.batteryUpdatedAt)}` : "aguardando STATUS#")],
        ["Nível de tensão", s.voltageText || (s.voltageLevel !== undefined ? `${s.voltageLevel}/6` : null),
            s.voltageLevel !== undefined ? `heartbeat ${s.voltageLevel}/6` : null],
        ["Sinal GSM", s.gsmText || s.gsmSignalText || null,
            [s.gsmLevel !== undefined ? `${s.gsmLevel}/4` : null, s.gsmSignal !== undefined ? `CSQ ${s.gsmSignal}/31` : null]
                .filter(Boolean).join(" · ")],
    ];

    if (s.externalVoltage !== undefined) {
        linhas.push(["Alimentação externa", `${s.externalVoltage} V`]);
    }

    linhas.push(
        ["Energia externa (bit)", simNao(s.externalPower, "Conectada", "Desconectada")],
        ["Ignição (ACC)", simNao(s.acc, "Ligada", "Desligada"), "fio laranja"],
        ["Relé (bloqueio)", simNao(s.relayCut, "Cortado", "Normal")]
    );

    if (t.lbs) {
        linhas.push(["Torre (LBS)", `MCC ${t.lbs.mcc} · MNC ${t.lbs.mnc}`, `LAC ${t.lbs.lac} · Cell ${t.lbs.cellId}`]);
    }

    if (c.chip) linhas.push(["Chip (ICCID)", c.chip.iccid]);
    if (c.fusoLogin) linhas.push(["Fuso (login)", c.fusoLogin.texto]);

    return linhas;
}

function linhasConfig(t: DadosServidor): { linhas: LinhaKv[]; avisos: [string, string][] } {
    const c = t.deviceConfig || {};

    type Alarme = NonNullable<typeof c.vibracao>;

    const alarme = (item: Alarme | undefined, extra?: (i: Alarme) => string) =>
        item ? simNao(item.ligado) + (item.ligado && extra ? ` · ${extra(item)}` : "") : null;
    const modo = (i: Alarme) => i.modoTexto || `modo ${i.modo}`;

    const linhas: LinhaKv[] = [
        ["Envio de GPS (TIMER)", c.timer ? `ACC ON ${c.timer.accOnSeg} s · ACC OFF ${c.timer.accOffSeg} s` : null],
        ["Heartbeat (HBT)",
            c.hbt
                ? (c.hbt.accOnSeg === 0 && c.hbt.accOffMin === 0
                    ? "Padrão do aparelho (0,0)"
                    : `ACC ON ${c.hbt.accOnSeg} s · ACC OFF ${c.hbt.accOffMin} min`)
                : (c.hbtParam ? `${c.hbtParam.valor} ${c.hbtParam.unidade || ""}` : null)],
        ["Vibração (SENALM)", alarme(c.vibracao, modo)],
        ["Corte de energia", alarme(c.corteEnergia, (i) => `modo ${i.modo} · ${i.deteccaoSeg} s`)],
        ["Bateria baixa", alarme(c.bateriaBaixa, modo)],
        ["Deslocamento", alarme(c.deslocamento, (i) => `${i.raioM} m · modo ${i.modo}`)],
        ["Velocidade (aparelho)", alarme(c.excessoVelocidade, (i) => `${i.limiteKmh} km/h por ${i.tempoSeg} s`)],
        ["Relé", c.rele ? simNao(c.rele.cortado, "Cortado", "Normal") : null],
        ["Fuso", c.fusoSms ? c.fusoSms.texto : null],
        ["Telefones SOS / central",
            c.telefones ? `${c.telefones.sos} / ${c.telefones.center}` : null,
            c.telefones && !c.telefones.sos && !c.telefones.center ? "nenhum: o aparelho não manda SMS nem liga" : null],
        ["Modo de energia (PWRMD)", c.status && c.status.modoEnergia !== null ? c.status.modoEnergia : null],
        ["Economia derruba conexão", c.sonoDesconecta === undefined ? null : simNao(c.sonoDesconecta, "Sim", "Não")],
    ];

    if (c.servidor) {
        linhas.push(["Servidor configurado", `${c.servidor.endereco}:${c.servidor.porta}`]);
    }

    const avisos: [string, string][] = [];

    if (c.vibracao && c.vibracao.ligado === false) {
        avisos.push(["Vibração desligada", 'As rotas só abrem pela confirmação do GPS (mais lenta). Use "Ligar alarme de vibração" com modo 0.']);
    }

    if (c.timer && c.timer.accOffSeg > 60) {
        avisos.push(["Envio de GPS lento", `Sem o fio do ACC o rastreador fica sempre em ACC OFF: ${c.timer.accOffSeg} s entre posições.`]);
    }

    if (c.sonoDesconecta === true) {
        avisos.push(["Modo de economia", "O rastreador desconecta do servidor quando parado e aparece offline."]);
    }

    return { linhas, avisos };
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

interface Evento {
    id: number;
    hora: string;
    imei: string;
    tipo: string;
    texto: string;
}

interface LinhaTerminal {
    id: number;
    hora: string;
    texto: string;
    classe: string;
}

let proximoId = 1;

export function Servidor({ visivel }: { visivel: boolean }) {
    const { rastreadores } = useEstado();

    const [aba, setAba] = useState<Aba>("rastreadores");
    const [trackers, setTrackers] = useState<DadosServidor[]>([]);
    const [imei, setImei] = useState<string | null>(null);
    const [nomes, setNomes] = useState<Map<string, string>>(new Map());
    const [retorno, setRetorno] = useState<{ texto: string; tom: Tom } | null>(null);

    const [catalogo, setCatalogo] = useState<DefinicaoComando[]>([]);
    const [comandoId, setComandoId] = useState("");
    const [valores, setValores] = useState<Record<string, string>>({});
    const [enviandoComando, setEnviandoComando] = useState(false);
    const [lendoConfig, setLendoConfig] = useState(false);

    const [comandos, setComandos] = useState<Comando[] | null>(null);
    const [todosComandos, setTodosComandos] = useState(false);
    const [pacotes, setPacotes] = useState<Pacotes | null>(null);

    const [rawDia, setRawDia] = useState(hojeBrasilia);
    const [rawLimite, setRawLimite] = useState("500");
    const [raw, setRaw] = useState<{ carregando?: boolean; erro?: string; dados?: LogBruto; dia?: string } | null>(null);

    const [eventos, setEventos] = useState<Evento[]>([]);
    const [soSelecionado, setSoSelecionado] = useState(false);

    const [terminal, setTerminal] = useState<LinhaTerminal[]>([]);
    const [terminalLimpo, setTerminalLimpo] = useState(false);
    const [rolagem, setRolagem] = useState(true);
    const areaTerminal = useRef<HTMLDivElement>(null);

    const imeiRef = useRef(imei);
    const visivelRef = useRef(visivel);

    imeiRef.current = imei;
    visivelRef.current = visivel;

    const tracker = trackers.find((t) => t.imei === imei) || null;
    const comandoAtual = catalogo.find((c) => c.id === comandoId) || null;

    /** "Moto · 867689065681597" (nome da lista do painel, se houver). */
    function rotuloTracker(valor: string) {
        const exibicao = valor.length === 16 && valor.startsWith("0") ? valor.slice(1) : valor;
        const nome = nomes.get(valor);

        return nome ? `${nome} · ${exibicao}` : exibicao;
    }

    // --------------------------------------------------------------
    // CARGA
    // --------------------------------------------------------------

    // Nomes da lista do admin no painel (a lista vem do estado).
    useEffect(() => {
        setNomes(new Map(rastreadores.map((r) => [r.imei, r.nome])));
    }, [rastreadores]);

    const carregarComandos = useCallback(async (alvo: string | null) => {
        if (!alvo) {
            setComandos(null);
            return;
        }

        const dados = await admin<{ comandos: Comando[] }>(`/tracker/${encodeURIComponent(alvo)}/comandos`);

        if (alvo === imeiRef.current) setComandos(dados.comandos);
    }, []);

    const carregarPacotes = useCallback(async (alvo: string | null) => {
        if (!alvo) return;

        const dados = await admin<Pacotes>(`/tracker/${encodeURIComponent(alvo)}/pacotes`);

        if (alvo === imeiRef.current) setPacotes(dados);
    }, []);

    const atualizarTudo = useCallback(async () => {
        try {
            const lista = await admin<DadosServidor[]>("/trackers");
            const anterior = imeiRef.current;
            const escolhido = lista.length === 0 ? null : lista.some((t) => t.imei === anterior) ? anterior : lista[0].imei;

            setTrackers(lista);
            setImei(escolhido);
            imeiRef.current = escolhido;

            await Promise.all([carregarComandos(escolhido), carregarPacotes(escolhido)]);
        } catch (erro) {
            setRetorno({ texto: (erro as Error).message, tom: "danger" });
        }
    }, [carregarComandos, carregarPacotes]);

    // Primeira visita: catálogo de comandos.
    const catalogoPedido = useRef(false);

    useEffect(() => {
        if (!visivel || catalogoPedido.current) return;

        catalogoPedido.current = true;

        admin<DefinicaoComando[]>("/comandos")
            .then((lista) => {
                setCatalogo(lista);
                setComandoId(lista.find((c) => c.grupo === "consulta")?.id || lista[0]?.id || "");
            })
            .catch((erro: Error) => setRetorno({ texto: erro.message, tom: "danger" }));
    }, [visivel]);

    // Visível: atualiza já e a cada 5 s.
    useEffect(() => {
        if (!visivel) return;

        atualizarTudo();

        const timer = setInterval(() => {
            if (!document.hidden) atualizarTudo();
        }, ATUALIZACAO_MS);

        return () => clearInterval(timer);
    }, [visivel, atualizarTudo]);

    // Parâmetros do comando escolhido, com os valores padrão.
    useEffect(() => {
        setValores(Object.fromEntries((comandoAtual?.parametros || []).map((p) => [p.nome, String(p.padrao)])));
    }, [comandoAtual]);

    // --------------------------------------------------------------
    // TEMPO REAL: eventos, terminal e atualização sem esperar o ciclo
    // --------------------------------------------------------------

    const esperaAtualizar = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    useOuvir((acontecimento) => {
        if (acontecimento.tipo === "mensagem") {
            const mensagem = acontecimento.mensagem;

            setEventos((lista) => [
                { id: proximoId++, hora: hora(), imei: mensagem.imei || "", tipo: mensagem.tipo || "MSG", texto: JSON.stringify(mensagem) },
                ...lista,
            ].slice(0, MAX_EVENTOS));

            // Posição/status novos: atualiza a tela sem esperar o ciclo.
            if (visivelRef.current && ["LOCATION", "STATUS", "MOVEMENT", "COMMAND"].includes(mensagem.tipo)) {
                clearTimeout(esperaAtualizar.current);
                esperaAtualizar.current = setTimeout(atualizarTudo, 800);
            }
        }

        if (acontecimento.tipo === "terminal") {
            const agora = hora();
            const novas = String(acontecimento.texto).split("\n").map((linha) => {
                let classe = "";

                if (/erro|error/i.test(linha)) classe = "erro";
                else if (linha.includes("Pacote recebido:")) classe = "pacote";
                else if (/^=+$/.test(linha)) classe = "separador";

                return { id: proximoId++, hora: agora, texto: linha, classe };
            });

            setTerminal((lista) => [...lista, ...novas].slice(-MAX_LINHAS_TERMINAL));
        }
    });

    // Rolagem automática do terminal.
    useLayoutEffect(() => {
        if (rolagem && visivel && aba === "terminal" && areaTerminal.current) {
            areaTerminal.current.scrollTop = areaTerminal.current.scrollHeight;
        }
    }, [terminal, rolagem, visivel, aba]);

    // --------------------------------------------------------------
    // AÇÕES
    // --------------------------------------------------------------

    function selecionarTracker(novo: string) {
        setImei(novo);
        imeiRef.current = novo;
        setComandos(null);
        setPacotes(null);
        setRaw(null);
        carregarComandos(novo).catch(() => {});
        carregarPacotes(novo).catch(() => {});

        if (aba === "log") carregarRaw(novo);
    }

    function mostrarAba(nova: Aba) {
        setAba(nova);

        if (nova === "log" && !raw) carregarRaw(imei);
    }

    async function carregarRaw(alvo: string | null, dia = rawDia, limite = rawLimite) {
        if (!alvo) return;

        setRaw({ carregando: true });

        try {
            const dados = await admin<LogBruto>(`/tracker/${encodeURIComponent(alvo)}/raw?data=${dia || hojeBrasilia()}&limite=${limite}`);

            setRaw({ dados, dia: dia || hojeBrasilia() });
        } catch (erro) {
            setRaw({ erro: (erro as Error).message });
        }
    }

    async function enviarComando(evento: FormEvent) {
        evento.preventDefault();

        const item = comandoAtual;

        if (!item || !imei) return;

        if (item.perigoso) {
            const ok = await confirmar({
                titulo: `${item.titulo}?`,
                mensagem: item.descricao || "Confirme o envio.",
                confirmar: "Enviar",
                perigo: true,
            });

            if (!ok) return;
        }

        const parametros: Record<string, number | string> = {};

        for (const p of item.parametros) {
            const valor = valores[p.nome] ?? "";

            parametros[p.nome] = valor === "" ? "" : Number(valor);
        }

        setEnviandoComando(true);
        setRetorno({ texto: "Enviando…", tom: "neutral" });

        try {
            const comando = await admin<Comando>(`/tracker/${encodeURIComponent(imei)}/comandos`, "POST", { comando: item.id, parametros });

            setRetorno({ texto: `Na fila: ${comando.texto}`, tom: "ok" });
            await carregarComandos(imei);
        } catch (erro) {
            setRetorno({ texto: (erro as Error).message, tom: "danger" });
        } finally {
            setEnviandoComando(false);
        }
    }

    async function lerConfiguracao() {
        if (!imei) return;

        const ids = ["PARAM", "TIMER", "HBT", "SENALM", "POWERALM", "MOVING", "RELAY", "STATUS"];

        setLendoConfig(true);

        try {
            for (const id of ids) {
                await admin(`/tracker/${encodeURIComponent(imei)}/comandos`, "POST", { comando: id });
            }

            setRetorno({ texto: "Consultas de configuração na fila.", tom: "ok" });
            await carregarComandos(imei);
        } catch (erro) {
            setRetorno({ texto: (erro as Error).message, tom: "danger" });
        } finally {
            setLendoConfig(false);
        }
    }

    function cancelarComando(id: string) {
        if (!imei) return;

        admin(`/tracker/${encodeURIComponent(imei)}/comandos/${encodeURIComponent(id)}`, "DELETE")
            .then(() => carregarComandos(imei))
            .catch((erro: Error) => setRetorno({ texto: erro.message, tom: "danger" }));
    }

    // --------------------------------------------------------------
    // DESENHO
    // --------------------------------------------------------------

    const config = tracker ? linhasConfig(tracker) : null;
    const comandosVisiveis = comandos ? (todosComandos ? comandos : comandos.slice(0, COMANDOS_VISIVEIS)) : [];
    const ativa = (nome: Aba) => `adm-aba ${aba === nome ? "ativa" : ""}`;

    return (
        <>
            <div className="tela-cabecalho">
                <div>
                    <h1>Servidor</h1>
                    <p className="muted">Monitor e administração dos rastreadores (só admin).</p>
                </div>
                <select className="seletor-tela" aria-label="Rastreador" value={imei ?? ""} onChange={(e) => selecionarTracker(e.target.value)}>
                    {trackers.length === 0 ? (
                        <option value="">Nenhum rastreador ainda</option>
                    ) : (
                        trackers.map((t) => (
                            <option key={t.imei} value={t.imei}>{`${rotuloTracker(t.imei)}${t.online ? " · online" : " · offline"}`}</option>
                        ))
                    )}
                </select>
            </div>

            <nav className="adm-abas" role="tablist">
                {ABAS.map(([id, rotulo]) => (
                    <button key={id} type="button" className={aba === id ? "ativa" : ""} onClick={() => mostrarAba(id)}>{rotulo}</button>
                ))}
            </nav>

            {/* RASTREADORES */}
            <section className={ativa("rastreadores")}>
                <div className="cartao adm-cartao">
                    <h2>Rastreadores no servidor</h2>
                    <p className="sub">Todos os IMEIs que já se conectaram, atualizados ao vivo. Clique em um para ver o aparelho e enviar comandos.</p>
                    {trackers.length === 0 ? (
                        <Vazio texto="Nenhum rastreador se conectou a este servidor ainda." />
                    ) : (
                        <Tabela cabecalhos={["Rastreador", "Situação", "Comunicação", "Posição", "Velocidade", "Ignição", "Na fila"]}>
                            {trackers.map((t) => {
                                const gps = t.gps;
                                const s = t.deviceStatus || {};
                                const temPosicao = gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude);

                                return (
                                    <tr
                                        key={t.imei}
                                        className={`clicavel${t.imei === imei ? " selecionada" : ""}`}
                                        onClick={(e) => {
                                            if ((e.target as HTMLElement).closest("a")) return;
                                            selecionarTracker(t.imei);
                                            mostrarAba("aparelho");
                                        }}
                                    >
                                        <td><div>{nomes.get(t.imei) || "—"}</div><div className="mono muted">{t.imei}</div></td>
                                        <td className="nowrap"><Selo texto={t.online ? "Online" : "Offline"} tom={t.online ? "ok" : "danger"} /></td>
                                        <td className="nowrap">{formatarHaQuanto(t.lastSeen)}</td>
                                        <td>
                                            {temPosicao ? (
                                                <a href={`https://www.google.com/maps/search/?api=1&query=${gps.latitude},${gps.longitude}`} target="_blank" rel="noopener">
                                                    {`${gps.latitude.toFixed(5)}, ${gps.longitude.toFixed(5)} ↗`}
                                                </a>
                                            ) : "sem posição ainda"}
                                        </td>
                                        <td className="nowrap">{gps ? `${Math.round(gps.velocidade || 0)} km/h · ${gps.satelites ?? "—"} sat.` : "—"}</td>
                                        <td className="nowrap">{typeof s.acc === "boolean" ? (s.acc ? "Ligada" : "Desligada") : "—"}</td>
                                        <td className="num">{String(t.comandosNaFila || 0)}</td>
                                    </tr>
                                );
                            })}
                        </Tabela>
                    )}
                </div>
            </section>

            {/* APARELHO E COMANDOS */}
            <section className={`${ativa("aparelho")} adm-grade`}>
                <div className="cartao adm-cartao">
                    <div className="adm-cabeca">
                        <div>
                            <h2>Aparelho</h2>
                            <p className="sub">Estado atual informado pelo rastreador.</p>
                        </div>
                        {tracker ? <Selo texto={tracker.online ? "Online" : "Offline"} tom={tracker.online ? "ok" : "danger"} /> : <Selo texto="—" tom="neutral" />}
                    </div>
                    {tracker ? <ListaKv linhas={linhasAparelho(tracker)} /> : <dl className="kv" />}
                </div>

                <div className="cartao adm-cartao">
                    <div className="adm-cabeca">
                        <div>
                            <h2>Configuração do aparelho</h2>
                            <p className="sub">
                                {!tracker
                                    ? "Lida das respostas dos comandos."
                                    : tracker.deviceConfig?.lidoDoAparelhoEm
                                        ? `Lida do aparelho em ${dataHora(tracker.deviceConfig.lidoDoAparelhoEm)}.`
                                        : 'Ainda não lida do aparelho. Use "Ler agora".'}
                            </p>
                        </div>
                        <button className="botao secundario compacto" type="button" disabled={lendoConfig} onClick={lerConfiguracao}>Ler agora</button>
                    </div>
                    {config ? <ListaKv linhas={config.linhas} /> : <dl className="kv" />}
                    <div className="avisos-config">
                        {config?.avisos.map(([titulo, texto]) => (
                            <div key={titulo} className="aviso-config"><strong>{titulo}</strong>{texto}</div>
                        ))}
                    </div>
                </div>

                <div className="cartao adm-cartao">
                    <h2>Enviar comando</h2>
                    <p className="sub">Vai pela conexão TCP, sem SMS. Com o rastreador offline, espera a próxima conexão.</p>

                    <form autoComplete="off" onSubmit={enviarComando}>
                        <label className="campo">
                            <span>Comando</span>
                            <select value={comandoId} onChange={(e) => setComandoId(e.target.value)}>
                                {(Object.keys(GRUPOS) as DefinicaoComando["grupo"][]).map((grupo) => (
                                    <optgroup key={grupo} label={GRUPOS[grupo]}>
                                        {catalogo.filter((c) => c.grupo === grupo).map((c) => (
                                            <option key={c.id} value={c.id}>{c.titulo + (c.texto ? `  (${c.texto})` : "")}</option>
                                        ))}
                                    </optgroup>
                                ))}
                            </select>
                        </label>
                        <p className="muted adm-desc">{comandoAtual?.descricao || ""}</p>
                        <div>
                            {comandoAtual?.parametros.map((p) => (
                                <label key={`${comandoAtual.id}-${p.nome}`} className="campo">
                                    <span>{`${p.rotulo} (${p.min}–${p.max})`}</span>
                                    <input
                                        type="number"
                                        inputMode="numeric"
                                        name={p.nome}
                                        min={p.min}
                                        max={p.max}
                                        step={1}
                                        value={valores[p.nome] ?? ""}
                                        onChange={(e) => setValores((v) => ({ ...v, [p.nome]: e.target.value }))}
                                    />
                                    {p.ajuda && <small>{p.ajuda}</small>}
                                </label>
                            ))}
                        </div>
                        <div className="adm-acoes">
                            <button className={comandoAtual?.perigoso ? "botao perigo" : "botao"} type="submit" disabled={enviandoComando}>Enviar</button>
                            <span className={`adm-retorno ${retorno ? `tom-${retorno.tom}` : ""}`} role="status">{retorno?.texto}</span>
                        </div>
                    </form>
                </div>

                <div className="cartao adm-cartao largo">
                    <h2>Comandos</h2>
                    <p className="sub">Fila e histórico (mais recentes primeiro), inclusive as consultas automáticas do servidor. Atualiza sozinho.</p>
                    {comandos && comandos.length === 0 && (
                        <Vazio texto='Nenhum comando enviado ainda. Comece por "Parâmetros gerais (PARAM#)" para confirmar que o J16 aceita comandos pelo TCP.' />
                    )}
                    {comandos && comandos.length > 0 && (
                        <>
                            <Tabela cabecalhos={["Criado", "Comando", "Status", "Resposta", "Origem", ""]}>
                                {comandosVisiveis.map((c) => {
                                    const st = STATUS[c.status] || [c.status, "neutral"];

                                    return (
                                        <tr key={c.id}>
                                            <td className="nowrap">{dataHora(c.criadoEm)}</td>
                                            <td><div>{c.titulo}</div><div className="mono">{c.texto}</div></td>
                                            <td className="nowrap"><Selo texto={st[0]} tom={st[1]} /></td>
                                            <td className="mono">{c.resposta || ""}</td>
                                            <td className="nowrap">{c.origem === "automatico" ? "Servidor" : (c.solicitante || "admin")}</td>
                                            <td>
                                                {c.status === "PENDENTE" && (
                                                    <button className="botao secundario pequeno" type="button" onClick={() => cancelarComando(c.id)}>Cancelar</button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </Tabela>
                            {comandos.length > COMANDOS_VISIVEIS && (
                                <div className="adm-acoes adm-mais">
                                    <span className="muted">{`Mostrando ${comandosVisiveis.length} de ${comandos.length}.`}</span>
                                    <button className="botao secundario pequeno" type="button" onClick={() => setTodosComandos((t) => !t)}>
                                        {todosComandos ? `Só os ${COMANDOS_VISIVEIS} mais recentes` : "Mostrar todos"}
                                    </button>
                                </div>
                            )}
                        </>
                    )}
                </div>
            </section>

            {/* PACOTES */}
            <section className={ativa("pacotes")}>
                <div className="cartao adm-cartao">
                    <h2>Pacotes recebidos</h2>
                    <p className="sub">Tudo que o rastreador já mandou, por protocolo. "DESCONHECIDO" = ainda não mapeado no parser.</p>
                    {pacotes && (pacotes.protocolos.length === 0 ? (
                        <Vazio texto="Nenhum pacote contado ainda." />
                    ) : (
                        <Tabela cabecalhos={["Protocolo", "Tipo", "Total", "CRC inválido", "Último", "Último pacote (hex)"]}>
                            {pacotes.protocolos.map((p) => (
                                <tr key={p.protocolo}>
                                    <td className="mono nowrap">{p.protocolo}</td>
                                    <td><Selo texto={p.tipo} tom={p.tipo === "DESCONHECIDO" || p.tipo === "EVENTO" ? "warn" : "ok"} /></td>
                                    <td className="num">{String(p.total)}</td>
                                    <td className="num">{String(p.crcInvalido || 0)}</td>
                                    <td className="nowrap">{dataHora(p.ultimoEm)}</td>
                                    <td className="mono">{p.ultimoHex || ""}</td>
                                </tr>
                            ))}
                        </Tabela>
                    ))}

                    <h2 className="adm-subtitulo">Códigos de alarme</h2>
                    <p className="sub">Para mapear: ative um alarme por vez no aparelho, provoque o evento e veja qual código chegou.</p>
                    {pacotes && (pacotes.alarmes.length === 0 ? (
                        <Vazio texto="Nenhum alarme contado ainda." />
                    ) : (
                        <Tabela cabecalhos={["Código", "Nome", "Descrição", "Total", "Último", "Último pacote (hex)"]}>
                            {pacotes.alarmes.map((a) => (
                                <tr key={a.codigo}>
                                    <td className="mono nowrap">{a.codigo}</td>
                                    <td><Selo texto={a.nome || "?"} tom={a.conhecido ? "ok" : "warn"} /></td>
                                    <td>{a.descricao || ""}</td>
                                    <td className="num">{String(a.total)}</td>
                                    <td className="nowrap">{dataHora(a.ultimoEm)}</td>
                                    <td className="mono">{a.ultimoHex || ""}</td>
                                </tr>
                            ))}
                        </Tabela>
                    ))}
                </div>
            </section>

            {/* LOG BRUTO */}
            <section className={ativa("log")}>
                <div className="cartao adm-cartao">
                    <h2>Log bruto</h2>
                    <p className="sub">Pacotes exatamente como trafegaram (RX = do rastreador, TX = do servidor). Arquivos em data/raw/.</p>
                    <div className="adm-controles">
                        <input type="date" aria-label="Dia" value={rawDia} onChange={(e) => setRawDia(e.target.value)} />
                        <select aria-label="Quantidade" value={rawLimite} onChange={(e) => setRawLimite(e.target.value)}>
                            <option value="200">Últimos 200</option>
                            <option value="500">Últimos 500</option>
                            <option value="2000">Últimos 2000</option>
                        </select>
                        <button className="botao secundario compacto" type="button" onClick={() => carregarRaw(imei)}>Carregar</button>
                    </div>
                    <div>
                        {raw?.carregando && <Vazio texto="Carregando…" />}
                        {raw?.erro && <Vazio texto={raw.erro} />}
                        {raw?.dados && raw.dados.linhas.length === 0 && <Vazio texto={`Nada registrado em ${raw.dia}.`} />}
                        {raw?.dados && raw.dados.linhas.length > 0 && (
                            <>
                                <p className="sub">{`Mostrando ${raw.dados.linhas.length} de ${raw.dados.total} linhas (mais recentes primeiro).`}</p>
                                <div className="raw-log">
                                    {raw.dados.linhas.slice().reverse().map((linha, i) => (
                                        <div key={i} className="raw-linha">
                                            <span>{hora(linha.horario)}</span>
                                            <span className={`dir-${linha.direcao}`}>{linha.direcao}</span>
                                            <span>
                                                <span>{linha.hex}</span>
                                                {linha.nota && <span className="nota">{linha.nota}</span>}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </section>

            {/* EVENTOS */}
            <section className={ativa("eventos")}>
                <div className="cartao adm-cartao">
                    <div className="adm-cabeca">
                        <div>
                            <h2>Eventos ao vivo</h2>
                            <p className="sub">Mensagens do WebSocket (posição, status, movimento, alertas, comandos), mais recentes primeiro.</p>
                        </div>
                        <div className="adm-controles">
                            <label className="adm-check">
                                <input type="checkbox" checked={soSelecionado} onChange={(e) => setSoSelecionado(e.target.checked)} /> Só o rastreador selecionado
                            </label>
                            <button className="botao secundario compacto" type="button" onClick={() => setEventos([])}>Limpar</button>
                        </div>
                    </div>
                    <div className="eventos">
                        {eventos.length === 0 && <Vazio texto="Aguardando eventos…" />}
                        {eventos.map((ev) => (
                            <div key={ev.id} className={`evento ${soSelecionado && ev.imei && ev.imei !== imei ? "oculto" : ""}`}>
                                <span className="hora">{ev.hora}</span>
                                <Selo texto={ev.tipo} tom={TOM_EVENTO[ev.tipo] || "neutral"} />
                                {ev.texto}
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            {/* TERMINAL */}
            <section className={ativa("terminal")}>
                <div className="cartao adm-cartao">
                    <div className="adm-cabeca">
                        <div>
                            <h2>Terminal do servidor</h2>
                            <p className="sub">Somente visualização: o mesmo que aparece no console do servidor.</p>
                        </div>
                        <div className="adm-controles">
                            <button
                                className="botao secundario compacto"
                                type="button"
                                onClick={() => {
                                    setTerminal([]);
                                    setTerminalLimpo(true);
                                }}
                            >
                                Limpar
                            </button>
                            <button className="botao secundario compacto" type="button" onClick={() => setRolagem((r) => !r)}>
                                Rolagem automática: {rolagem ? "ligada" : "desligada"}
                            </button>
                        </div>
                    </div>
                    <div className="terminal" ref={areaTerminal}>
                        {terminal.length === 0 && (
                            <Vazio texto={terminalLimpo ? "Terminal limpo. Aguardando novos pacotes…" : "Aguardando dados do servidor…"} />
                        )}
                        {terminal.map((linha) => (
                            <div key={linha.id}>
                                <span className="hora">[{linha.hora}]</span>
                                <span className={linha.classe}>{linha.texto}</span>
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            {/* CONFIGURAÇÃO */}
            <section className={`${ativa("config")} adm-grade`}>
                <ConfigDoServidor visivel={visivel && aba === "config"} />
            </section>

            {/* CONECTAR APP */}
            <section className={`${ativa("app")} adm-grade`}>
                <ConectarApp visivel={visivel && aba === "app"} />
            </section>
        </>
    );
}

