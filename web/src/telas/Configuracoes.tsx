// web/src/telas/Configuracoes.tsx
//
// Tela Configurações (src/screens/Settings do app), só com o que faz
// sentido no navegador. O resto da tela do app é do próprio celular
// (biometria, URL da API, atualização do app, restaurar padrões).
//   - Aparência: os temas do app (APP_THEMES; o único lugar para escolher);
//   - Conta: resumo e atalho para a tela Perfil (foto, nome e senha);
//   - Monitoramento: Modo Vigilante e notificações do navegador;
//   - Configuração do J16: o que o servidor já leu do aparelho, "Ler do
//     aparelho agora" (consultas livres PARAM, TIMER, HBT, SENALM e
//     STATUS) e o atalho para ajustar em Comandos > Parâmetros (trancado
//     com a senha do servidor);
//   - Consumo de combustível de cada rastreador (custo estimado dos
//     Relatórios), salvo neste navegador.

import { useEffect, useState } from "react";
import { api } from "../api";
import { Avatar } from "../componentes/Avatar";
import { avisar } from "../componentes/ui";
import { doServidor, selecionado, selecionar, useEstado, useOuvir } from "../estado";
import { Icone } from "../icones";
import { nomeDeExibicao, usePerfil, usePermissoes } from "../perfil";
import { decimal, lerCombustivel, lerDecimal, salvarCombustivel } from "../relatorio";
import { irPara } from "../rotas";
import { sair, type Usuario } from "../sessao";
import { configLidaEm, montarDetalhes } from "../status";
import { TEMAS, trocarTema, useTema } from "../tema";
import type { Rastreador, StatusComando } from "../tipos";
import { desligarVigilante, notificacaoDisponivel, useVigilante } from "../vigilante";

import "../estilos/configuracoes.css";

// O que o servidor consulta sozinho ao conectar (CONSULTAS_DE_CONFIG em
// tcp/commandService.js) + o STATUS (bateria, GSM).
const CONSULTAS_DA_LEITURA = ["PARAM", "TIMER", "HBT", "SENALM", "STATUS"];

const TERMINADOS = new Set<StatusComando>(["RESPONDIDO", "SEM_RESPOSTA", "EXPIRADO", "CANCELADO"]);

// ------------------------------------------------------------------
// APARÊNCIA
// ------------------------------------------------------------------

function Aparencia() {
    const atual = useTema();

    return (
        <section className="cartao config-bloco">
            <h2>Aparência</h2>
            <p className="muted pequeno">Os temas do aplicativo. Fica salvo neste navegador.</p>
            <div className="temas">
                {TEMAS.map((t) => (
                    // data-tema no próprio cartão: a prévia usa as cores daquele tema.
                    <button key={t.valor} type="button" data-tema={t.valor} className={`tema-cartao ${atual === t.valor ? "ativo" : ""}`} aria-pressed={atual === t.valor} onClick={() => trocarTema(t.valor)}>
                        <span className="tema-previa" aria-hidden="true">
                            <span className="tema-previa-topo" />
                            <span className="tema-previa-corpo">
                                <span className="tema-previa-linha" />
                                <span className="tema-previa-linha curta" />
                                <span className="tema-previa-botao" />
                            </span>
                        </span>
                        <span className="tema-nome">
                            {t.rotulo}
                            {atual === t.valor && <Icone nome="ok" classe="pequeno" />}
                        </span>
                    </button>
                ))}
            </div>
        </section>
    );
}

// ------------------------------------------------------------------
// CONTA
// ------------------------------------------------------------------

function Conta({ usuario }: { usuario: Usuario }) {
    const perfil = usePerfil();
    const nome = nomeDeExibicao(perfil, usuario);

    return (
        <section className="cartao config-bloco">
            <h2>Conta</h2>
            <div className="config-conta">
                <Avatar nome={nome} foto={perfil?.foto} tamanho={48} />
                <div>
                    <b>{nome}</b>
                    <small className="muted">{usuario.usuario} · {usuario.perfil === "admin" ? "Administrador" : "Usuário"}</small>
                </div>
            </div>
            <div className="config-acoes">
                <button className="botao secundario" type="button" onClick={sair}>
                    <Icone nome="sair" classe="pequeno" /> Sair do painel
                </button>
                <span className="espaco" />
                <button className="botao" type="button" onClick={() => irPara("perfil")}>
                    <Icone nome="usuario" classe="pequeno" /> Editar perfil
                </button>
            </div>
            <p className="muted pequeno config-conta-dica">Foto, nome e senha ficam no Perfil (também pelo seu nome, no canto de cima).</p>
        </section>
    );
}

// ------------------------------------------------------------------
// MONITORAMENTO
// ------------------------------------------------------------------

function Monitoramento() {
    const vigilante = useVigilante();
    const disponivel = notificacaoDisponivel();
    const [permissao, setPermissao] = useState<NotificationPermission | null>(() => (disponivel ? Notification.permission : null));

    async function pedirPermissao() {
        try {
            setPermissao(await Notification.requestPermission());
        } catch {
            /* ignora */
        }
    }

    const notificacao = !disponivel
        ? { tom: "neutral", texto: "Indisponível", dica: "O navegador só mostra notificações do sistema em HTTPS ou em localhost. Os avisos aparecem na própria página, com som." }
        : permissao === "granted"
            ? { tom: "ok", texto: "Permitidas", dica: "Os avisos do Vigilante aparecem também como notificação do sistema." }
            : permissao === "denied"
                ? { tom: "danger", texto: "Bloqueadas", dica: "Libere nas permissões do site, no cadeado da barra de endereço." }
                : { tom: "warn", texto: "Não decidido", dica: "Permita para receber os avisos mesmo com a aba em segundo plano." };

    return (
        <section className="cartao config-bloco">
            <h2>Notificações e monitoramento</h2>

            <div className="config-item">
                <div>
                    <b>Modo Vigilante</b>
                    <p className="muted pequeno">
                        {vigilante
                            ? `Vigiando ${vigilante.nome}: avisa se o veículo se mover e a cada alerta do servidor, enquanto o painel estiver aberto.`
                            : "Desligado. Liga na tela Mapa, para um rastreador por vez."}
                    </p>
                </div>
                {vigilante ? (
                    <button className="botao secundario compacto" type="button" onClick={desligarVigilante}>Desligar</button>
                ) : (
                    <button className="botao secundario compacto" type="button" onClick={() => irPara("mapa")}>
                        <Icone nome="vigilante" classe="pequeno" /> Ir para o Mapa
                    </button>
                )}
            </div>

            <div className="config-item">
                <div>
                    <b>Notificações do navegador <span className={`selo tom-${notificacao.tom}`}>{notificacao.texto}</span></b>
                    <p className="muted pequeno">{notificacao.dica}</p>
                </div>
                {disponivel && permissao === "default" && (
                    <button className="botao secundario compacto" type="button" onClick={() => void pedirPermissao()}>Permitir</button>
                )}
            </div>
        </section>
    );
}

// ------------------------------------------------------------------
// CONFIGURAÇÃO DO J16
// ------------------------------------------------------------------

interface Leitura {
    imei: string;
    status: Record<string, StatusComando>;
}

function ConfigJ16() {
    const e = useEstado();
    const rastreador = selecionado(e);
    const dados = doServidor(rastreador, e);
    const permissoes = usePermissoes();
    const [leitura, setLeitura] = useState<Leitura | null>(null);
    const [enviando, setEnviando] = useState(false);

    // O status das consultas chega pelo WebSocket (COMMAND).
    useOuvir((a) => {
        if (a.tipo !== "comando" || !leitura || a.imei !== leitura.imei || !(a.comando.id in leitura.status)) return;

        setLeitura((atual) => (atual ? { ...atual, status: { ...atual.status, [a.comando.id]: a.comando.status } } : atual));
    });

    async function ler() {
        if (!rastreador || !dados) return;

        setEnviando(true);

        const status: Record<string, StatusComando> = {};
        let falha: string | null = null;

        for (const comando of CONSULTAS_DA_LEITURA) {
            try {
                const enviado = await api.post<{ id: string; status: StatusComando }>(`/api/tracker/${rastreador.imei}/comandos`, { comando, parametros: {} });

                status[enviado.id] = enviado.status;
            } catch (erro) {
                falha = (erro as Error).message;
            }
        }

        setEnviando(false);

        if (Object.keys(status).length) setLeitura({ imei: rastreador.imei, status });
        if (falha) avisar(falha, { tom: "erro", titulo: "Leitura do aparelho" });
    }

    const lista = leitura && leitura.imei === rastreador?.imei ? Object.values(leitura.status) : [];
    const respondidas = lista.filter((s) => s === "RESPONDIDO").length;
    const terminadas = lista.filter((s) => TERMINADOS.has(s)).length;
    const secoes = dados ? montarDetalhes(dados.deviceStatus, dados.deviceConfig) : [];

    return (
        <section className="cartao config-bloco">
            <div className="painel-cabeca">
                <h2>Configuração do J16</h2>
                <select className="seletor-tela" aria-label="Rastreador" value={rastreador?.id ?? ""} disabled={e.rastreadores.length === 0} onChange={(ev) => selecionar(ev.target.value)}>
                    {e.rastreadores.map((r) => <option key={r.id} value={r.id}>{r.nome}</option>)}
                </select>
            </div>

            {!rastreador ? (
                <p className="muted">Adicione um rastreador no Início.</p>
            ) : !dados ? (
                <p className="aviso info">Este IMEI ({rastreador.imeiExibicao}) ainda não se comunicou com o servidor.</p>
            ) : (
                <>
                    <p className="muted pequeno">
                        O que o servidor já leu do aparelho. Ele consulta sozinho quando o rastreador conecta; dá para pedir de novo aqui.
                    </p>

                    {secoes.length === 0 ? (
                        <p className="muted">O servidor ainda não recebeu detalhes deste aparelho.</p>
                    ) : (
                        <div className="config-j16">
                            {secoes.map((secao) => (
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
                            ))}
                        </div>
                    )}

                    <p className="detalhes-rodape muted">{configLidaEm(dados.deviceConfig) ?? "Configuração ainda não lida do aparelho."}</p>

                    {lista.length > 0 && (
                        <p className={`aviso ${terminadas === lista.length ? (respondidas === lista.length ? "ok" : "erro") : "info"} config-leitura`}>
                            {terminadas < lista.length
                                ? `${respondidas} de ${lista.length} consultas respondidas. ${dados.online ? "Aguardando o aparelho…" : "O rastreador está offline: as consultas esperam a próxima conexão (até 24 h)."}`
                                : respondidas === lista.length
                                    ? "Leitura concluída: os dados acima já estão atualizados."
                                    : `${respondidas} de ${lista.length} consultas respondidas; as outras não tiveram resposta. Veja em Comandos.`}
                        </p>
                    )}

                    {/* Ler e ajustar são comandos ao aparelho (permissão "comandos"). */}
                    {permissoes.comandos !== "nenhum" && (
                        <div className="config-acoes">
                            <button className="botao secundario" type="button" disabled={enviando || (lista.length > 0 && terminadas < lista.length)} onClick={() => void ler()}>
                                {enviando ? <span className="girando pequeno" /> : <Icone nome="atualizar" classe="pequeno" />} Ler do aparelho agora
                            </button>
                            <span className="espaco" />
                            {permissoes.comandos === "completo" && (
                                <button className="botao" type="button" onClick={() => irPara("comandos")} title="Comandos > Configuração (pede a senha do servidor)">
                                    <Icone nome="cadeado" classe="pequeno" /> Ajustar em Comandos
                                </button>
                            )}
                        </div>
                    )}
                </>
            )}
        </section>
    );
}

// ------------------------------------------------------------------
// COMBUSTÍVEL
// ------------------------------------------------------------------

function LinhaCombustivel({ rastreador }: { rastreador: Rastreador }) {
    const [salvo, setSalvo] = useState(() => lerCombustivel(rastreador.id));
    const [km, setKm] = useState(salvo ? decimal(salvo.kmPorLitro) : "");
    const [preco, setPreco] = useState(salvo ? decimal(salvo.precoLitro) : "");

    // Editado em Relatórios: relê.
    useEffect(() => {
        function reler(evento: Event) {
            if ((evento as CustomEvent).detail !== rastreador.id) return;

            const novo = lerCombustivel(rastreador.id);

            setSalvo(novo);
            setKm(novo ? decimal(novo.kmPorLitro) : "");
            setPreco(novo ? decimal(novo.precoLitro) : "");
        }

        window.addEventListener("cc-combustivel", reler);

        return () => window.removeEventListener("cc-combustivel", reler);
    }, [rastreador.id]);

    const kmNum = lerDecimal(km);
    const precoNum = lerDecimal(preco);
    const valido = kmNum > 0 && precoNum > 0;
    const mudou = !salvo ? km !== "" || preco !== "" : kmNum !== salvo.kmPorLitro || precoNum !== salvo.precoLitro;

    return (
        <tr>
            <td><b>{rastreador.nome}</b></td>
            <td><input className="config-numero" inputMode="decimal" placeholder="ex.: 12,5" aria-label={`Consumo de ${rastreador.nome} em km por litro`} value={km} onChange={(e) => setKm(e.target.value)} /></td>
            <td><input className="config-numero" inputMode="decimal" placeholder="ex.: 6,29" aria-label={`Preço do litro para ${rastreador.nome}`} value={preco} onChange={(e) => setPreco(e.target.value)} /></td>
            <td className="acoes-linha">
                {salvo && !mudou && <span className="selo tom-ok">Salvo</span>}
                {mudou && (
                    <button className="botao compacto" type="button" disabled={!valido} title={valido ? undefined : "Consumo e preço maiores que zero"} onClick={() => salvarCombustivel(rastreador.id, { kmPorLitro: kmNum, precoLitro: precoNum })}>
                        Salvar
                    </button>
                )}
                {salvo && (
                    <button className="botao-icone perigo" type="button" title="Limpar" onClick={() => salvarCombustivel(rastreador.id, null)}>
                        <Icone nome="apagar" />
                    </button>
                )}
            </td>
        </tr>
    );
}

function Combustivel() {
    const { rastreadores } = useEstado();

    return (
        <section className="cartao config-bloco">
            <h2>Consumo de combustível</h2>
            <p className="muted pequeno">Usado no custo estimado dos Relatórios. Fica salvo neste navegador (o aplicativo guarda o dele no celular).</p>
            {rastreadores.length === 0 ? (
                <p className="muted">Nenhum rastreador na sua lista.</p>
            ) : (
                <div className="tabela-rolagem">
                    <table className="tabela-dados">
                        <thead>
                            <tr><th>Rastreador</th><th>Consumo (km/l)</th><th>Preço do litro (R$)</th><th className="acoes-linha" /></tr>
                        </thead>
                        <tbody>
                            {rastreadores.map((r) => <LinhaCombustivel key={r.id} rastreador={r} />)}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export function Configuracoes({ usuario }: { usuario: Usuario }) {
    return (
        <>
            <div className="tela-cabecalho">
                <div>
                    <h1>Configurações</h1>
                    <p className="muted">Preferências deste painel, a sua conta e a configuração dos rastreadores.</p>
                </div>
            </div>

            <div className="config-grade">
                <div className="config-coluna">
                    <Aparencia />
                    <Conta usuario={usuario} />
                    <Monitoramento />
                </div>
                <div className="config-coluna">
                    <ConfigJ16 />
                    <Combustivel />
                </div>
            </div>
        </>
    );
}
