// web/src/telas/Comandos.tsx
//
// Tela Comandos: comandos ao rastreador PELA INTERNET (via servidor),
// como src/screens/SMS/InternetCommands.tsx do app. A parte SMS do app
// não vem para a web.
//
// - O catálogo vem do servidor (GET /api/comandos).
// - Consultas: livres. Conta com permissão só de consultas (tela
//   Usuários) não vê Configuração e Controle; o servidor recusa também.
// - Parâmetros (configuração e controle): seção trancada. Para abrir,
//   o usuário confirma a senha do servidor (POST /api/comandos/sessao).
//   A seção volta a trancar ao sair da tela ou quando o prazo vence.
// - O comando entra na fila do servidor; o status (na fila, enviado,
//   respondido...) chega pelo WebSocket (COMMAND). Sem WebSocket, a
//   tela consulta o servidor a cada poucos segundos.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, pedir } from "../api";
import { avisar, confirmar, Modal } from "../componentes/ui";
import { doServidor, lerEstado, selecionado, selecionar, useEstado, useOuvir } from "../estado";
import { Icone, type NomeIcone } from "../icones";
import { usePermissoes } from "../perfil";
import { cabecalho, type Usuario } from "../sessao";
import type { Comando, DefinicaoComando, StatusComando, Tom } from "../tipos";

const HISTORICO = 10;
const CONSULTA_MS = 4000;

const STATUS: Record<StatusComando, { rotulo: string; curto: string; tom: Tom; icone: NomeIcone }> = {
    PENDENTE: { rotulo: "Na fila: sai quando o rastreador estiver conectado (até 24 h)", curto: "Na fila", tom: "info", icone: "relogio" },
    ENVIADO: { rotulo: "Enviado: aguardando a resposta do rastreador", curto: "Enviado", tom: "warn", icone: "comandos" },
    RESPONDIDO: { rotulo: "Respondido", curto: "Respondido", tom: "ok", icone: "ok" },
    SEM_RESPOSTA: { rotulo: "O rastreador não respondeu em 1 minuto", curto: "Sem resposta", tom: "danger", icone: "atencao" },
    EXPIRADO: { rotulo: "Expirou na fila (o rastreador não conectou em 24 h)", curto: "Expirou", tom: "neutral", icone: "relogio" },
    CANCELADO: { rotulo: "Cancelado", curto: "Cancelado", tom: "neutral", icone: "fechar" },
};

const TERMINADOS = new Set<string>(["RESPONDIDO", "SEM_RESPOSTA", "EXPIRADO", "CANCELADO"]);

const ABAS_COMANDOS: [DefinicaoComando["grupo"], string][] = [
    ["consulta", "Consultas"],
    ["configuracao", "Configuração"],
    ["controle", "Controle"],
];

/** Sessão dos Parâmetros (POST /api/comandos/sessao). */
interface SessaoComandos {
    token: string;
    usuario: string;
    expiraEm: string;
}

function dataCurta(valor: string | undefined) {
    const d = valor ? new Date(valor) : null;

    if (!d || Number.isNaN(d.getTime())) return "";

    return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "");
}

function horaCurta(valor: string) {
    const d = new Date(valor);

    return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function infoStatus(status: string) {
    return STATUS[status as StatusComando] || { rotulo: status, curto: status, tom: "neutral" as Tom, icone: "info" as NomeIcone };
}

// ------------------------------------------------------------------
// MODAIS
// ------------------------------------------------------------------

function ModalSenha({ usuario, aoLiberar, aoFechar }: {
    usuario: string;
    aoLiberar: (sessao: SessaoComandos) => void;
    aoFechar: () => void;
}) {
    const [senha, setSenha] = useState("");
    const [erro, setErro] = useState("");
    const [enviando, setEnviando] = useState(false);
    const campo = useRef<HTMLInputElement>(null);

    async function enviar(evento: FormEvent) {
        evento.preventDefault();
        setErro("");
        setEnviando(true);

        try {
            // 401 aqui é senha errada, não sessão vencida.
            const sessao = await pedir<SessaoComandos>("POST", "/api/comandos/sessao", { usuario, senha }, { sairSe401: false });

            aoLiberar(sessao);
        } catch (falha) {
            setErro((falha as Error).message);
            setEnviando(false);
            campo.current?.select();
        }
    }

    return (
        <Modal titulo="Liberar parâmetros" largura={400} aoFechar={aoFechar}>
            <form noValidate onSubmit={enviar}>
                <p className="muted">Configuração e controle mexem no rastreador. Confirme a senha do servidor para liberar por alguns minutos.</p>
                <label className="campo">
                    <span>Usuário</span>
                    <input type="text" value={usuario} readOnly />
                </label>
                <label className="campo">
                    <span>Senha</span>
                    <input ref={campo} type="password" autoComplete="current-password" value={senha} onChange={(e) => setSenha(e.target.value)} />
                </label>
                {erro && <p className="aviso erro" role="alert">{erro}</p>}
                <div className="modal-acoes">
                    <button className="botao secundario" type="button" onClick={aoFechar}>Cancelar</button>
                    <button className="botao" type="submit" disabled={enviando}>Liberar</button>
                </div>
            </form>
        </Modal>
    );
}

function ModalParametros({ definicao, aoEnviar, aoFechar }: {
    definicao: DefinicaoComando;
    aoEnviar: (valores: Record<string, number>) => void;
    aoFechar: () => void;
}) {
    const [valores, setValores] = useState<Record<string, string>>(() =>
        Object.fromEntries(definicao.parametros.map((p) => [p.nome, String(p.padrao ?? "")]))
    );
    const [erro, setErro] = useState("");

    function enviar(evento: FormEvent<HTMLFormElement>) {
        evento.preventDefault();

        const lidos: Record<string, number> = {};

        for (const p of definicao.parametros) {
            const valor = Number(String(valores[p.nome]).trim());

            if (!Number.isInteger(valor) || valor < p.min || valor > p.max) {
                setErro(`${p.rotulo}: use um número inteiro entre ${p.min} e ${p.max}.`);
                (evento.currentTarget.elements.namedItem(p.nome) as HTMLInputElement | null)?.focus();
                return;
            }

            lidos[p.nome] = valor;
        }

        aoEnviar(lidos);
    }

    return (
        <Modal titulo={definicao.titulo} largura={420} aoFechar={aoFechar}>
            <form noValidate onSubmit={enviar}>
                {definicao.descricao && <p className="muted">{definicao.descricao}</p>}
                {definicao.parametros.map((p) => (
                    <label key={p.nome} className="campo">
                        <span>{p.rotulo} ({p.min} a {p.max})</span>
                        <input
                            type="number"
                            inputMode="numeric"
                            step={1}
                            name={p.nome}
                            min={p.min}
                            max={p.max}
                            value={valores[p.nome]}
                            onChange={(e) => setValores((v) => ({ ...v, [p.nome]: e.target.value }))}
                        />
                        {p.ajuda && <small>{p.ajuda}</small>}
                    </label>
                ))}
                {erro && <p className="aviso erro" role="alert">{erro}</p>}
                <div className="modal-acoes">
                    <button className="botao secundario" type="button" onClick={aoFechar}>Cancelar</button>
                    <button className={`botao ${definicao.perigoso ? "perigo" : ""}`} type="submit">Enviar</button>
                </div>
            </form>
        </Modal>
    );
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export function Comandos({ usuario, visivel }: { usuario: Usuario; visivel: boolean }) {
    const e = useEstado();
    const rastreador = selecionado(e);
    const dados = doServidor(rastreador, e);
    const imeiAtual = rastreador?.imei ?? null;

    const [catalogo, setCatalogo] = useState<DefinicaoComando[] | null>(null);
    const [erroCatalogo, setErroCatalogo] = useState<string | null>(null);

    const [atual, setAtual] = useState<Comando | null>(null);
    const [historico, setHistorico] = useState<Comando[]>([]);
    const [enviando, setEnviando] = useState<string | null>(null);

    const [aba, setAba] = useState<DefinicaoComando["grupo"]>("consulta");
    const soConsultas = usePermissoes().comandos !== "completo";

    // Permissão tirada com a tela aberta: volta para Consultas.
    useEffect(() => {
        if (soConsultas && aba !== "consulta") setAba("consulta");
    }, [soConsultas, aba]);

    const [sessao, setSessao] = useState<SessaoComandos | null>(null);
    const [parametrosAbertos, setParametrosAbertos] = useState(false);
    const [pedindoSenha, setPedindoSenha] = useState(false);
    const [parametrosDe, setParametrosDe] = useState<DefinicaoComando | null>(null);

    // Os ouvintes e os timers precisam dos valores mais novos.
    const imeiRef = useRef(imeiAtual);
    const sessaoRef = useRef(sessao);
    const atualRef = useRef(atual);

    imeiRef.current = imeiAtual;
    sessaoRef.current = sessao;
    atualRef.current = atual;

    const sessaoValida = () => Boolean(sessaoRef.current) && Date.parse(sessaoRef.current!.expiraEm) > Date.now();

    /** Coloca/atualiza no histórico (mais recente primeiro). */
    const atualizarComando = useCallback((comando: Comando) => {
        setAtual((a) => (a && a.id === comando.id ? comando : a));
        setHistorico((lista) => {
            if (lista.some((item) => item.id === comando.id)) {
                return lista.map((item) => (item.id === comando.id ? comando : item));
            }

            // Consultas automáticas do servidor não entram (como no app).
            if (comando.origem === "automatico") return lista;

            return [comando, ...lista].slice(0, HISTORICO);
        });
    }, []);

    // --------------------------------------------------------------
    // TRANCA DE PARÂMETROS
    // --------------------------------------------------------------

    const trancar = useCallback(() => {
        const token = sessaoRef.current?.token;

        sessaoRef.current = null;
        setSessao(null);
        setParametrosAbertos(false);

        if (token) {
            fetch("/api/comandos/sessao", {
                method: "DELETE",
                headers: { ...cabecalho(), "x-comando-token": token },
            }).catch(() => {});
        }
    }, []);

    function alternarParametros() {
        if (parametrosAbertos) {
            trancar();
        } else if (sessaoValida()) {
            setParametrosAbertos(true);
        } else {
            setPedindoSenha(true);
        }
    }

    // Saiu da tela: tranca Parâmetros (como o app).
    const visivelAntes = useRef(visivel);

    useEffect(() => {
        if (visivelAntes.current && !visivel && sessaoRef.current) {
            trancar();
        }

        visivelAntes.current = visivel;
    }, [visivel, trancar]);

    // --------------------------------------------------------------
    // CARGA
    // --------------------------------------------------------------

    const carregarCatalogo = useCallback(async () => {
        setErroCatalogo(null);

        try {
            setCatalogo(await api.get<DefinicaoComando[]>("/api/comandos"));
        } catch (falha) {
            setCatalogo(null);
            setErroCatalogo((falha as Error).message);
        }
    }, []);

    useEffect(() => {
        carregarCatalogo();
    }, [carregarCatalogo]);

    // Trocou de rastreador (ou ele acabou de aparecer no servidor):
    // zera o comando em exibição e busca o histórico dele.
    const conhecido = Boolean(dados);

    useEffect(() => {
        setAtual(null);
        setHistorico([]);

        if (!imeiAtual || !conhecido) return;

        let vivo = true;

        api.get<{ comandos: Comando[] }>(`/api/tracker/${imeiAtual}/comandos?limite=${HISTORICO}&automaticos=0`)
            .then((resposta) => vivo && setHistorico(resposta.comandos))
            .catch(() => {
                /* sem histórico */
            });

        return () => {
            vivo = false;
        };
    }, [imeiAtual, conhecido]);

    useOuvir((acontecimento) => {
        if (acontecimento.tipo === "comando" && acontecimento.imei === imeiRef.current) {
            atualizarComando(acontecimento.comando);
        }
    });

    // Sem WebSocket: confere o comando em andamento de tempos em tempos.
    useEffect(() => {
        const timer = setInterval(async () => {
            const comando = atualRef.current;
            const imei = imeiRef.current;

            if (!visivel || lerEstado().conectado || !comando || TERMINADOS.has(comando.status) || !imei) return;

            try {
                atualizarComando(await api.get<Comando>(`/api/tracker/${imei}/comandos/${encodeURIComponent(comando.id)}`));
            } catch {
                /* tenta de novo */
            }
        }, CONSULTA_MS);

        return () => clearInterval(timer);
    }, [visivel, atualizarComando]);

    // --------------------------------------------------------------
    // ENVIO
    // --------------------------------------------------------------

    async function enviar(definicao: DefinicaoComando, parametros: Record<string, number> = {}) {
        const imei = imeiRef.current;

        if (!imei) return;

        setEnviando(definicao.id);

        try {
            const comando = await api.post<Comando>(`/api/tracker/${imei}/comandos`, { comando: definicao.id, parametros });

            setAtual(comando);
            atualizarComando(comando);
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Erro ao enviar comando" });
        } finally {
            setEnviando(null);
        }
    }

    async function confirmarEEnviar(definicao: DefinicaoComando, parametros: Record<string, number>) {
        if (definicao.perigoso) {
            const ok = await confirmar({
                titulo: `${definicao.titulo}?`,
                mensagem: definicao.descricao || "Confirme o envio do comando.",
                confirmar: "Sim, enviar",
                perigo: true,
            });

            if (!ok) return;
        }

        enviar(definicao, parametros);
    }

    function aoClicarComando(definicao: DefinicaoComando) {
        // A seção pode ter vencido com a tela aberta.
        if (definicao.grupo !== "consulta" && !sessaoValida()) {
            trancar();
            avisar("O prazo para mexer nos parâmetros venceu. Confirme a senha de novo.", { tom: "info" });
            return;
        }

        if (definicao.parametros.length > 0) {
            setParametrosDe(definicao);
            return;
        }

        confirmarEEnviar(definicao, {});
    }

    async function cancelar(comando: Comando) {
        try {
            atualizarComando(await api.del<Comando>(`/api/tracker/${imeiAtual}/comandos/${encodeURIComponent(comando.id)}`));
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Não foi possível cancelar" });
        }
    }

    // --------------------------------------------------------------
    // DESENHO
    // --------------------------------------------------------------

    function desenharCatalogo(lista: DefinicaoComando[]) {
        const trancada = aba !== "consulta" && !parametrosAbertos;
        const daAba = lista.filter((d) => d.grupo === aba);

        return (
            <section className="cartao comandos-catalogo">
                <div className="painel-cabeca">
                    <h2>Catálogo de comandos</h2>
                </div>
                <div className="abas-linha">
                    {ABAS_COMANDOS.filter(([id]) => !soConsultas || id === "consulta").map(([id, rotulo]) => (
                        <button key={id} className={`aba-linha ${aba === id ? "ativa" : ""}`} type="button" onClick={() => setAba(id)}>
                            {id !== "consulta" && <Icone nome={parametrosAbertos ? "cadeadoAberto" : "cadeado"} classe="pequeno" />}
                            {rotulo} <span className="contador">{lista.filter((d) => d.grupo === id).length}</span>
                        </button>
                    ))}
                </div>
                {parametrosAbertos && sessao && (
                    <div className="liberado muted">
                        <Icone nome="cadeadoAberto" classe="pequeno" /> Liberado para <b>{sessao.usuario}</b> até {horaCurta(sessao.expiraEm)}{" "}
                        <button className="link" type="button" onClick={trancar}>Trancar agora</button>
                    </div>
                )}
                {trancada ? (
                    <div className="tranca">
                        <span className="tranca-icone"><Icone nome="cadeado" /></span>
                        <div>
                            <b>Configuração e controle estão trancados</b>
                            <p className="muted">Esses comandos mudam o rastreador (alarmes, intervalos, bloqueio). Confirme a senha do servidor para liberar por alguns minutos.</p>
                        </div>
                        <button className="botao" type="button" onClick={alternarParametros}>
                            <Icone nome="cadeadoAberto" classe="pequeno" /> Liberar
                        </button>
                    </div>
                ) : (
                    <div className="comando-lista">
                        {daAba.map((d) => (
                            <div key={d.id} className="comando-linha">
                                <div className="comando-info">
                                    <b>{d.titulo}</b>
                                    <span className="mono-pequeno muted">{d.texto || ""}</span>
                                    {d.descricao && <small className="muted">{d.descricao}</small>}
                                </div>
                                <button className={`botao compacto ${d.perigoso ? "perigo" : "secundario"}`} type="button" disabled={Boolean(enviando)} onClick={() => aoClicarComando(d)}>
                                    {enviando === d.id ? (
                                        <span className="girando pequeno" />
                                    ) : (
                                        <><Icone nome="comandos" classe="pequeno" /> {d.parametros.length ? "Configurar" : "Enviar"}</>
                                    )}
                                </button>
                            </div>
                        ))}
                    </div>
                )}
            </section>
        );
    }

    function desenharAtual() {
        if (!atual) {
            return (
                <section className="cartao comando-atual vazio-lateral">
                    <h3>Comando em andamento</h3>
                    <p className="muted">Escolha um comando no catálogo. O status (na fila, enviado, respondido) e a resposta do rastreador aparecem aqui.</p>
                </section>
            );
        }

        let info = infoStatus(atual.status);
        const andando = !TERMINADOS.has(atual.status);

        // Online, "na fila" é só esperar a vez: o servidor manda um comando
        // por vez (inclusive as consultas automáticas dele).
        if (atual.status === "PENDENTE" && dados?.online) {
            info = { ...info, rotulo: "Na fila: sai assim que o comando anterior terminar" };
        }

        return (
            <section className="cartao comando-atual">
                <div className="painel-cabeca">
                    <h3>Comando em andamento</h3>
                    <span className={`selo tom-${info.tom}`}>{info.curto || atual.status}</span>
                </div>
                <div className="comando-atual-topo">
                    <b>{atual.titulo}</b>
                    <span className="mono-pequeno muted">{atual.texto}</span>
                </div>
                <div className={`comando-status texto-${info.tom}`}>
                    {andando ? <span className="girando pequeno" /> : <Icone nome={info.icone} classe="pequeno" />}
                    <span>{info.rotulo}</span>
                </div>
                {atual.resposta && <pre className="comando-resposta">{atual.resposta}</pre>}
                <p className="muted pequeno">
                    {dataCurta(atual.criadoEm)}{atual.solicitante ? ` · por ${atual.solicitante}` : ""}{e.conectado ? "" : " · atualizando a cada poucos segundos"}
                </p>
                {atual.status === "PENDENTE" && (
                    <button className="botao secundario compacto" type="button" onClick={() => cancelar(atual)}>Cancelar comando</button>
                )}
            </section>
        );
    }

    function desenharHistorico() {
        return (
            <section className="cartao comandos-historico">
                <div className="painel-cabeca"><h3>Últimos comandos</h3></div>
                <div className="tabela-rolagem">
                    <table className="tabela-dados">
                        <thead><tr><th>Quando</th><th>Comando</th><th>Status</th></tr></thead>
                        <tbody>
                            {historico.length ? (
                                historico.map((c) => {
                                    const info = infoStatus(c.status);

                                    return (
                                        <tr key={c.id} className={`clicavel ${atual?.id === c.id ? "selecionada" : ""}`} onClick={() => setAtual(c)}>
                                            <td className="nowrap">{dataCurta(c.criadoEm)}</td>
                                            <td className="corta" title={c.titulo}>
                                                {c.titulo}
                                                {c.solicitante && <div className="muted pequeno">por {c.solicitante}</div>}
                                            </td>
                                            <td><span className={`selo tom-${info.tom}`}>{info.curto}</span></td>
                                        </tr>
                                    );
                                })
                            ) : (
                                <tr><td colSpan={3} className="muted centro">Nenhum comando enviado ainda.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </section>
        );
    }

    let corpo;

    if (!rastreador) {
        corpo = (
            <div className="cartao vazio">
                <div className="avatar grande"><Icone nome="comandos" /></div>
                <h3>Nenhum rastreador na sua lista</h3>
                <p className="muted">Adicione um rastreador no Início para mandar comandos pela internet.</p>
                <a className="botao" href="#/inicio">Ir para o Início</a>
            </div>
        );
    } else if (!dados) {
        corpo = <p className="aviso info">Este IMEI ({rastreador.imeiExibicao}) ainda não se comunicou com o servidor. Os comandos ficam disponíveis assim que o rastreador se conectar.</p>;
    } else if (!catalogo) {
        corpo = erroCatalogo ? (
            <div className="aviso erro">
                {erroCatalogo} <button className="botao secundario compacto" type="button" onClick={carregarCatalogo}>Tentar de novo</button>
            </div>
        ) : (
            <div className="girando" />
        );
    } else {
        corpo = (
            <div className="comandos-grade">
                {desenharCatalogo(catalogo)}
                <div className="comandos-lateral">
                    {desenharAtual()}
                    {desenharHistorico()}
                </div>
            </div>
        );
    }

    return (
        <>
            <div className="tela-cabecalho">
                <div>
                    <h1>Comandos</h1>
                    <p className="muted">Pela internet, via servidor: sem gastar SMS.</p>
                </div>
                <div className="cabecalho-acoes">
                    <span>
                        {dados && (dados.online ? (
                            <span className="selo tom-ok"><span className="bolinha" />Online: os comandos saem em ordem, um por vez</span>
                        ) : (
                            <span className="selo tom-warn"><span className="bolinha" />Offline: os comandos esperam a próxima conexão (até 24 h)</span>
                        ))}
                    </span>
                    <select className="seletor-tela" aria-label="Rastreador" value={rastreador?.id ?? ""} disabled={e.rastreadores.length === 0} onChange={(ev) => selecionar(ev.target.value)}>
                        {e.rastreadores.map((r) => <option key={r.id} value={r.id}>{r.nome}</option>)}
                    </select>
                </div>
            </div>

            <div className="comandos-corpo">{corpo}</div>

            {pedindoSenha && (
                <ModalSenha
                    usuario={usuario.usuario}
                    aoFechar={() => setPedindoSenha(false)}
                    aoLiberar={(nova) => {
                        sessaoRef.current = nova;
                        setSessao(nova);
                        setParametrosAbertos(true);
                        setPedindoSenha(false);
                    }}
                />
            )}

            {parametrosDe && (
                <ModalParametros
                    definicao={parametrosDe}
                    aoFechar={() => setParametrosDe(null)}
                    aoEnviar={(valores) => {
                        const definicao = parametrosDe;

                        setParametrosDe(null);
                        confirmarEEnviar(definicao, valores);
                    }}
                />
            )}
        </>
    );
}
