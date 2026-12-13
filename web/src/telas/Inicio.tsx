// web/src/telas/Inicio.tsx
//
// Tela Início do painel web, em formato de painel de controle:
//   - indicadores (total, online, em movimento, offline);
//   - tabela dos rastreadores do usuário, com busca e ações por linha;
//   - à direita, os detalhes do rastreador selecionado (selos e o que o
//     servidor leu do J16: o "Status do aparelho" do TrackerCard do app).
// Clicar numa linha seleciona; "Ver no mapa" abre o Mapa nele.

import { useState } from "react";
import { api } from "../api";
import { RastreadorModal } from "../componentes/RastreadorModal";
import { avisar, confirmar, useRelogio } from "../componentes/ui";
import { carregarRastreadores, doServidor, selecionado, selecionar, useEstado, type Estado } from "../estado";
import { Icone, type NomeIcone } from "../icones";
import { usePermissoes } from "../perfil";
import { irPara } from "../rotas";
import {
    bateriaDe,
    configLidaEm,
    emMovimento,
    formatarHaQuanto,
    montarDetalhes,
    montarSelos,
    situacaoDe,
} from "../status";
import type { Rastreador, Tom } from "../tipos";

// ------------------------------------------------------------------
// PEDAÇOS
// ------------------------------------------------------------------

function Indicadores({ e }: { e: Estado }) {
    const lista = e.rastreadores;
    const dados = lista.map((r) => doServidor(r, e));
    const online = dados.filter((d) => d?.online).length;
    const andando = dados.filter((d) => d?.online && emMovimento(d)).length;
    const fora = lista.length - online;

    const blocos: { rotulo: string; valor: number; icone: NomeIcone; tom: Tom }[] = [
        { rotulo: "Rastreadores", valor: lista.length, icone: "rastreador", tom: "neutral" },
        { rotulo: "Online", valor: online, icone: "online", tom: "ok" },
        { rotulo: "Em movimento", valor: andando, icone: "viagem", tom: "ok" },
        { rotulo: "Offline ou sem dados", valor: fora, icone: "offline", tom: fora ? "danger" : "neutral" },
    ];

    return (
        <div className="indicadores">
            {blocos.map((b) => (
                <div key={b.rotulo} className="cartao indicador">
                    <span className={`indicador-icone tom-${b.tom}`}><Icone nome={b.icone} /></span>
                    <div>
                        <div className="indicador-valor">{b.valor}</div>
                        <div className="indicador-rotulo muted">{b.rotulo}</div>
                    </div>
                </div>
            ))}
        </div>
    );
}

type Acao = "mapa" | "comandos" | "editar" | "apagar";

function Linha({ rastreador, ativo, e, executar, podeEditar }: {
    rastreador: Rastreador;
    ativo: boolean;
    e: Estado;
    executar: (acao: Acao, r: Rastreador) => void;
    /** Permissão "rastreadores" (tela Usuários). */
    podeEditar: boolean;
}) {
    const dados = doServidor(rastreador, e);
    const situacao = situacaoDe(dados);
    const bateria = bateriaDe(dados?.deviceStatus);
    const velocidade = dados?.gps ? `${Math.round(Number(dados.gps.velocidade || 0))} km/h` : "—";
    const acc = dados?.deviceStatus?.acc;

    const botao = (acao: Acao, icone: NomeIcone, titulo: string, perigo = false) => (
        <button
            className={`botao-icone ${perigo ? "perigo" : ""}`}
            type="button"
            title={titulo}
            onClick={(evento) => {
                evento.stopPropagation();
                executar(acao, rastreador);
            }}
        >
            <Icone nome={icone} />
        </button>
    );

    return (
        <tr className={`clicavel ${ativo ? "selecionada" : ""}`} onClick={() => selecionar(rastreador.id)}>
            <td>
                <div className="celula-rastreador">
                    <span className="avatar pequeno"><Icone nome="rastreador" /></span>
                    <div>
                        <b>{rastreador.nome}</b>
                        <div className="muted mono-pequeno">{rastreador.imeiExibicao}</div>
                    </div>
                </div>
            </td>
            <td><span className={`selo tom-${situacao.tom}`}>{situacao.rotulo}</span></td>
            <td className="nowrap">{dados ? formatarHaQuanto(dados.lastSeen) : <span className="muted">nunca</span>}</td>
            <td className="nowrap num">{velocidade}</td>
            <td className="nowrap">{typeof acc === "boolean" ? (acc ? "Ligada" : "Desligada") : "—"}</td>
            <td className="nowrap">{bateria ? <span className={`texto-${bateria.tom}`}>{bateria.texto}</span> : "—"}</td>
            <td className="acoes-linha">
                {botao("mapa", "mapa", "Ver no mapa")}
                {podeEditar && botao("editar", "editar", "Editar")}
                {podeEditar && botao("apagar", "apagar", "Remover", true)}
            </td>
        </tr>
    );
}

function Detalhes({ rastreador, e, executar }: {
    rastreador: Rastreador | null;
    e: Estado;
    executar: (acao: Acao, r: Rastreador) => void;
}) {
    const permissoes = usePermissoes();

    if (!rastreador) {
        return <p className="muted">Selecione um rastreador na tabela.</p>;
    }

    const dados = doServidor(rastreador, e);
    const situacao = situacaoDe(dados);

    const topo = (
        <>
            <div className="detalhe-topo">
                <span className="avatar"><Icone nome="rastreador" /></span>
                <div>
                    <h3>{rastreador.nome}</h3>
                    <div className="muted mono-pequeno">IMEI {rastreador.imeiExibicao}</div>
                    <span className={`selo tom-${situacao.tom}`}>{situacao.rotulo}</span>
                </div>
            </div>
            <div className="detalhe-acoes">
                <button className="botao compacto" type="button" onClick={() => executar("mapa", rastreador)}>
                    <Icone nome="mapa" /> Ver no mapa
                </button>
                {permissoes.comandos !== "nenhum" && (
                    <button className="botao secundario compacto" type="button" onClick={() => executar("comandos", rastreador)}>
                        <Icone nome="comandos" /> Comandos
                    </button>
                )}
            </div>
        </>
    );

    if (!dados) {
        return (
            <>
                {topo}
                <p className="aviso info">Este IMEI ainda não se comunicou com o servidor. Confira se o número está certo e se o rastreador está ligado.</p>
            </>
        );
    }

    const selos = montarSelos(dados.online, dados.lastSeen, dados.deviceStatus, dados.gps?.satelites);
    const secoes = montarDetalhes(dados.deviceStatus, dados.deviceConfig);

    return (
        <>
            {topo}
            <div className="selos">
                {selos.map((selo) => (
                    <span key={selo.chave} className={`selo tom-${selo.tom}`}><Icone nome={selo.icone} classe="pequeno" />{selo.rotulo}</span>
                ))}
            </div>
            {secoes.length === 0 ? (
                <p className="muted">O servidor ainda não recebeu detalhes deste aparelho.</p>
            ) : (
                secoes.map((secao) => (
                    <div key={secao.titulo} className="detalhes-secao">
                        <h4>{secao.titulo}</h4>
                        {secao.linhas.map((linha) => (
                            <div key={linha.rotulo} className="detalhes-linha">
                                <span className="muted">{linha.rotulo}</span>
                                <span className="detalhes-valor">
                                    <b className={linha.tom ? `texto-${linha.tom}` : ""}>{linha.valor}</b>
                                    {linha.dica && <small className="muted">{linha.dica}</small>}
                                </span>
                            </div>
                        ))}
                    </div>
                ))
            )}
            <p className="detalhes-rodape muted">{configLidaEm(dados.deviceConfig) ?? "Configuração ainda não lida do aparelho."}</p>
        </>
    );
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export function Inicio() {
    const e = useEstado();
    const podeEditar = usePermissoes().rastreadores;
    const [busca, setBusca] = useState("");

    /** undefined = fechado; null = novo; rastreador = editar. */
    const [cadastro, setCadastro] = useState<Rastreador | null | undefined>(undefined);

    // "há X min" envelhece sozinho.
    useRelogio(30 * 1000);

    const lista = e.rastreadores;
    const ativo = selecionado(e);

    async function remover(rastreador: Rastreador) {
        const ok = await confirmar({
            titulo: "Remover rastreador",
            mensagem: `Remover "${rastreador.nome}" da sua lista? O histórico continua guardado no servidor; para voltar a acompanhar, é só adicionar o IMEI de novo.`,
            confirmar: "Remover",
            perigo: true,
        });

        if (!ok) return;

        try {
            await api.del(`/web/api/rastreadores/${rastreador.id}`);
            await carregarRastreadores();
            avisar(`${rastreador.nome} removido.`, { tom: "ok" });
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro" });
        }
    }

    function executar(acao: Acao, rastreador: Rastreador) {
        switch (acao) {
            case "mapa":
                selecionar(rastreador.id);
                irPara("mapa");
                break;
            case "comandos":
                selecionar(rastreador.id);
                irPara("comandos");
                break;
            case "editar":
                setCadastro(rastreador);
                break;
            case "apagar":
                remover(rastreador);
                break;
        }
    }

    const termo = busca.trim().toLowerCase();
    const visiveis = termo
        ? lista.filter((r) => r.nome.toLowerCase().includes(termo) || r.imeiExibicao.includes(termo.replace(/\D/g, "") || "\u0000"))
        : lista;

    return (
        <>
            <div className="tela-cabecalho">
                <div>
                    <h1>Início</h1>
                    <p className="muted">Visão geral dos seus rastreadores, atualizada ao vivo.</p>
                </div>
                {podeEditar && (
                    <div className="cabecalho-acoes">
                        <button className="botao" type="button" onClick={() => setCadastro(null)}>
                            <Icone nome="mais" /> Adicionar rastreador
                        </button>
                    </div>
                )}
            </div>

            {e.erroServidor && <p className="aviso erro">Não consegui consultar o servidor: {e.erroServidor}</p>}

            <Indicadores e={e} />

            {lista.length === 0 ? (
                <div className="cartao vazio">
                    <div className="avatar grande"><Icone nome="rastreador" /></div>
                    <h3>Nenhum rastreador ainda</h3>
                    {podeEditar ? (
                        <>
                            <p className="muted">Adicione um rastreador digitando o IMEI ou pelo celular, lendo um QR code.</p>
                            <button className="botao" type="button" onClick={() => setCadastro(null)}>
                                <Icone nome="mais" /> Adicionar rastreador
                            </button>
                        </>
                    ) : (
                        <p className="muted">Os rastreadores da sua conta são liberados pelo administrador. Fale com ele para ter acesso.</p>
                    )}
                </div>
            ) : (
                <div className="painel-grade">
                    <section className="cartao painel-tabela">
                        <div className="painel-cabeca">
                            <h2>Rastreadores</h2>
                            <label className="busca">
                                <Icone nome="busca" classe="pequeno" />
                                <input type="search" placeholder="Buscar por nome ou IMEI" aria-label="Buscar rastreador" value={busca} onChange={(ev) => setBusca(ev.target.value)} />
                            </label>
                        </div>
                        <div className="tabela-rolagem">
                            <table className="tabela-dados">
                                <thead>
                                    <tr>
                                        <th>Rastreador</th>
                                        <th>Situação</th>
                                        <th>Comunicação</th>
                                        <th className="num">Velocidade</th>
                                        <th>Ignição</th>
                                        <th>Bateria</th>
                                        <th className="acoes-linha">Ações</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {visiveis.length ? (
                                        visiveis.map((r) => <Linha key={r.id} rastreador={r} ativo={ativo?.id === r.id} e={e} executar={executar} podeEditar={podeEditar} />)
                                    ) : (
                                        <tr><td colSpan={7} className="muted centro">Nenhum rastreador encontrado.</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <p className="muted tabela-rodape">
                            {busca
                                ? `${visiveis.length} de ${lista.length} rastreadores`
                                : `${lista.length} ${lista.length === 1 ? "rastreador" : "rastreadores"}`}
                        </p>
                    </section>
                    <aside className="cartao painel-detalhe">
                        <Detalhes rastreador={ativo} e={e} executar={executar} />
                    </aside>
                </div>
            )}

            {cadastro !== undefined && <RastreadorModal rastreador={cadastro} aoFechar={() => setCadastro(undefined)} />}
        </>
    );
}
