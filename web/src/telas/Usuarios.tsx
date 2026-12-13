// web/src/telas/Usuarios.tsx
//
// Tela Usuários (só admin, #/usuarios): as contas do painel e o que cada
// uma pode ver e fazer. Dados de /admin/api/usuarios (api/usuariosRoutes.js).
//   - lista com busca e filtro (administradores, usuários, bloqueados,
//     online agora) e indicadores;
//   - ao lado, a conta escolhida em três abas:
//       Conta         nome, perfil, situação, acessos, senha provisória,
//                     bloquear, encerrar sessões, excluir
//       Permissões    modelos prontos e o ajuste fino (lista de
//                     rastreadores, histórico, relatórios, alertas,
//                     comandos), com o resumo do que aparece para a pessoa
//       Rastreadores  os rastreadores que a conta vê: escolhidos entre os
//                     do servidor ou por IMEI
//   - Novo usuário: login, nome, perfil, senha provisória, modelo de
//     permissões e rastreadores de uma vez.
// As regras (usuário principal, a própria conta, sempre um admin ativo)
// são do servidor (auth/userStore.js); aqui só escondem o que não vale.

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { Avatar } from "../componentes/Avatar";
import { avisar, confirmar, Interruptor, Modal, useRelogio } from "../componentes/ui";
import { Icone, type NomeIcone } from "../icones";
import { carregarPerfil, type NivelComando, type Permissoes } from "../perfil";
import type { Usuario } from "../sessao";
import { formatarHaQuanto } from "../status";

import "../estilos/usuarios.css";

// As sessões abertas ("online") são conferidas de tempos em tempos.
const ATUALIZAR_MS = 20 * 1000;

interface RastreadorDaConta {
    id: string;
    nome: string;
    imei: string;
    imeiExibicao: string;
}

interface Conta {
    usuario: string;
    nome: string;
    foto: string | null;
    perfil: "admin" | "usuario";
    principal: boolean;
    ativo: boolean;
    trocarSenha: boolean;
    permissoes: Permissoes;
    criadoEm: string | null;
    criadoPor: string | null;
    ultimoAcessoEm: string | null;
    senhaAlteradaEm: string | null;
    sessoes: number;
    ultimaAtividadeEm: string | null;
    rastreadores: RastreadorDaConta[];
}

interface RastreadorDoServidor {
    imei: string;
    imeiExibicao: string;
    nome: string;
    online: boolean;
    lastSeen: string | null;
}

type Filtro = "todos" | "admin" | "usuario" | "bloqueados" | "online";
type Aba = "conta" | "permissoes" | "rastreadores";

const FILTROS: [Filtro, string][] = [
    ["todos", "Todos"],
    ["admin", "Administradores"],
    ["usuario", "Usuários"],
    ["online", "Online agora"],
    ["bloqueados", "Bloqueados"],
];

const ABAS: [Aba, string, NomeIcone][] = [
    ["conta", "Conta", "usuario"],
    ["permissoes", "Permissões", "cadeado"],
    ["rastreadores", "Rastreadores", "rastreador"],
];

const MODELOS: { id: string; rotulo: string; descricao: string; permissoes: Permissoes }[] = [
    {
        id: "visualizar",
        rotulo: "Só visualizar",
        descricao: "Mapa, histórico e relatórios. Sem comandos e sem mudar nada.",
        permissoes: { rastreadores: false, comandos: "nenhum", alertas: false, historico: true, relatorios: true },
    },
    {
        id: "operador",
        rotulo: "Operador",
        descricao: "Também consulta o rastreador e ajusta alertas e cercas.",
        permissoes: { rastreadores: false, comandos: "consultas", alertas: true, historico: true, relatorios: true },
    },
    {
        id: "completo",
        rotulo: "Completo",
        descricao: "Tudo de um usuário, inclusive bloquear o veículo e montar a própria lista.",
        permissoes: { rastreadores: true, comandos: "completo", alertas: true, historico: true, relatorios: true },
    },
];

const ITENS: { chave: "historico" | "relatorios" | "alertas" | "rastreadores"; titulo: string; ajuda: string }[] = [
    { chave: "historico", titulo: "Histórico", ajuda: "Rotas, paradas e o trajeto de cada dia (tela Histórico)." },
    { chave: "relatorios", titulo: "Relatórios", ajuda: "Distância, tempo, médias e exportação por período (tela Relatórios)." },
    { chave: "alertas", titulo: "Mudar alertas e cercas", ajuda: "Sem isso, a tela Alertas e cercas fica só para ver." },
    { chave: "rastreadores", titulo: "Montar a própria lista", ajuda: "Adicionar, renomear e remover rastreadores (inclusive pelo QR). Sem isso, só o administrador escolhe." },
];

const NIVEIS: [NivelComando, string, string][] = [
    ["nenhum", "Nenhum", "Não vê a tela Comandos."],
    ["consultas", "Só consultas", "Pergunta ao rastreador (status, parâmetros...), sem mudar nada."],
    ["completo", "Todos", "Também configura o aparelho e bloqueia/desbloqueia o veículo (pede a senha)."],
];

function mesmasPermissoes(a: Permissoes, b: Permissoes) {
    return (Object.keys(a) as (keyof Permissoes)[]).every((k) => a[k] === b[k]);
}

/** Telas e ações que a pessoa vai ter, para o resumo. */
function oQueAparece(p: Permissoes) {
    return [
        "Início",
        "Mapa",
        p.alertas ? "Alertas e cercas" : "Alertas e cercas (só ver)",
        p.historico && "Histórico",
        p.relatorios && "Relatórios",
        p.comandos === "consultas" && "Comandos (só consultas)",
        p.comandos === "completo" && "Comandos",
        "Configurações",
        p.rastreadores && "montar a própria lista",
    ].filter(Boolean) as string[];
}

/** 12 caracteres fáceis de ditar (sem 0/O, 1/l/I). */
function gerarSenha() {
    const letras = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(12));

    return Array.from(bytes, (b) => letras[b % letras.length]).join("");
}

async function copiar(texto: string) {
    try {
        await navigator.clipboard.writeText(texto);
    } catch {
        const campo = document.createElement("textarea");

        campo.value = texto;
        document.body.appendChild(campo);
        campo.select();
        document.execCommand("copy");
        campo.remove();
    }

    avisar("Copiado.", { tom: "ok", duracaoMs: 2000 });
}

function dataCompleta(iso: string | null) {
    const data = iso ? new Date(iso) : null;

    if (!data || Number.isNaN(data.getTime())) return "—";

    return `${data.toLocaleDateString("pt-BR")} às ${data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
}

function nomeDe(conta: Conta) {
    return conta.nome || conta.usuario;
}

function situacaoDe(conta: Conta): { rotulo: string; tom: string } {
    if (!conta.ativo) return { rotulo: "Bloqueado", tom: "danger" };
    if (conta.trocarSenha) return { rotulo: "Senha provisória", tom: "warn" };

    return { rotulo: "Ativo", tom: "ok" };
}

// ------------------------------------------------------------------
// PEÇAS
// ------------------------------------------------------------------

function CampoSenha({ valor, aoMudar }: { valor: string; aoMudar: (v: string) => void }) {
    return (
        <div className="usu-senha">
            <input className="mono" autoComplete="new-password" spellCheck={false} value={valor} onChange={(e) => aoMudar(e.target.value)} placeholder="Pelo menos 8 caracteres" />
            <button className="botao secundario compacto" type="button" onClick={() => aoMudar(gerarSenha())}>Gerar</button>
            <button className="botao secundario compacto" type="button" disabled={!valor} onClick={() => void copiar(valor)}>Copiar</button>
        </div>
    );
}

function EscolhaModelo({ atual, aoEscolher }: { atual: Permissoes; aoEscolher: (p: Permissoes) => void }) {
    return (
        <div className="usu-modelos">
            {MODELOS.map((m) => {
                const ativo = mesmasPermissoes(m.permissoes, atual);

                return (
                    <button key={m.id} type="button" className={`usu-modelo ${ativo ? "ativo" : ""}`} aria-pressed={ativo} onClick={() => aoEscolher({ ...m.permissoes })}>
                        <b>{m.rotulo}{ativo && <Icone nome="ok" classe="pequeno" />}</b>
                        <span className="muted">{m.descricao}</span>
                    </button>
                );
            })}
        </div>
    );
}

// ------------------------------------------------------------------
// NOVO USUÁRIO
// ------------------------------------------------------------------

function ModalNovo({ disponiveis, aoFechar, aoCriar }: { disponiveis: RastreadorDoServidor[]; aoFechar: () => void; aoCriar: (conta: Conta, senha: string, avisos: string[]) => void }) {
    const [usuario, setUsuario] = useState("");
    const [nome, setNome] = useState("");
    const [perfil, setPerfil] = useState<"usuario" | "admin">("usuario");
    const [senha, setSenha] = useState(gerarSenha);
    const [exigirTroca, setExigirTroca] = useState(true);
    const [permissoes, setPermissoes] = useState<Permissoes>({ ...MODELOS[0].permissoes });
    const [escolhidos, setEscolhidos] = useState<Set<string>>(new Set());
    const [erro, setErro] = useState<string | null>(null);
    const [enviando, setEnviando] = useState(false);

    function alternar(imei: string) {
        setEscolhidos((atual) => {
            const novo = new Set(atual);

            if (novo.has(imei)) novo.delete(imei);
            else novo.add(imei);

            return novo;
        });
    }

    async function criar(evento: FormEvent) {
        evento.preventDefault();

        const login = usuario.trim();

        if (!login || !/^[A-Za-z0-9._@-]+$/.test(login)) return setErro("Login: só letras, números e . _ - @ (sem espaço).");
        if (senha.length < 8) return setErro("A senha provisória deve ter pelo menos 8 caracteres.");
        if (senha.toLowerCase() === login.toLowerCase()) return setErro("A senha não pode ser igual ao login.");

        if (perfil === "admin") {
            const sim = await confirmar({
                titulo: "Criar administrador",
                mensagem: "Administradores veem todos os rastreadores, mexem no servidor e gerenciam os outros usuários. Continuar?",
                confirmar: "Criar administrador",
            });

            if (!sim) return;
        }

        setEnviando(true);
        setErro(null);

        try {
            const resposta = await api.post<{ usuario: Conta; avisos: string[] }>("/admin/api/usuarios", {
                usuario: login,
                nome: nome.trim(),
                senha,
                perfil,
                trocarSenha: exigirTroca,
                permissoes: perfil === "usuario" ? permissoes : undefined,
                rastreadores: disponiveis.filter((t) => escolhidos.has(t.imei)).map((t) => ({ nome: t.nome || t.imeiExibicao.slice(-6), imei: t.imei })),
            });

            aoCriar(resposta.usuario, senha, resposta.avisos || []);
        } catch (falha) {
            setErro((falha as Error).message);
            setEnviando(false);
        }
    }

    return (
        <Modal titulo="Novo usuário" largura={680} aoFechar={aoFechar}>
            <form className="usu-novo" onSubmit={criar}>
                <div className="usu-duas">
                    <label className="campo">
                        <span>Login</span>
                        <input autoComplete="off" spellCheck={false} maxLength={64} placeholder="ex.: joao.silva" value={usuario} onChange={(e) => setUsuario(e.target.value)} />
                        <small>Usado para entrar; não muda depois.</small>
                    </label>
                    <label className="campo">
                        <span>Nome</span>
                        <input maxLength={60} placeholder="ex.: João Silva" value={nome} onChange={(e) => setNome(e.target.value)} />
                        <small>O que aparece no painel (opcional).</small>
                    </label>
                </div>

                <div className="campo">
                    <span>Perfil</span>
                    <div className="usu-segmentos">
                        <button type="button" className={perfil === "usuario" ? "ativo" : ""} onClick={() => setPerfil("usuario")}>Usuário</button>
                        <button type="button" className={perfil === "admin" ? "ativo" : ""} onClick={() => setPerfil("admin")}>Administrador</button>
                    </div>
                    <small>{perfil === "admin" ? "Acesso total: todos os rastreadores, tela Servidor e gestão de usuários." : "Vê só os rastreadores escolhidos, com as permissões abaixo."}</small>
                </div>

                <div className="campo">
                    <span>Senha provisória</span>
                    <CampoSenha valor={senha} aoMudar={setSenha} />
                    <label className="usu-check">
                        <input type="checkbox" checked={exigirTroca} onChange={(e) => setExigirTroca(e.target.checked)} />
                        Pedir uma senha nova no primeiro acesso
                    </label>
                </div>

                {perfil === "usuario" && (
                    <>
                        <div className="campo">
                            <span>Permissões</span>
                            <EscolhaModelo atual={permissoes} aoEscolher={setPermissoes} />
                            <small>Dá para ajustar item por item depois, na aba Permissões.</small>
                        </div>

                        <div className="campo">
                            <span>Rastreadores que ele vai ver ({escolhidos.size})</span>
                            {disponiveis.length === 0 ? (
                                <p className="muted pequeno">Nenhum rastreador no servidor ainda. Dá para adicionar por IMEI depois, na aba Rastreadores.</p>
                            ) : (
                                <div className="usu-escolha">
                                    {disponiveis.map((t) => (
                                        <label key={t.imei} className="usu-check">
                                            <input type="checkbox" checked={escolhidos.has(t.imei)} onChange={() => alternar(t.imei)} />
                                            <span className={`bolinha ${t.online ? "texto-ok" : "texto-neutral"}`} />
                                            <b>{t.nome || "Sem nome"}</b>
                                            <span className="muted mono-pequeno">{t.imeiExibicao}</span>
                                        </label>
                                    ))}
                                </div>
                            )}
                        </div>
                    </>
                )}

                {erro && <p className="aviso erro">{erro}</p>}

                <div className="modal-acoes">
                    <button className="botao secundario" type="button" onClick={aoFechar}>Cancelar</button>
                    <button className="botao" type="submit" disabled={enviando || !usuario.trim()}>
                        {enviando ? <span className="girando pequeno" /> : <Icone nome="mais" classe="pequeno" />} Criar usuário
                    </button>
                </div>
            </form>
        </Modal>
    );
}

/** Depois de criar ou redefinir: os dados para passar à pessoa. */
function ModalAcesso({ titulo, usuario, senha, provisoria, aoFechar }: { titulo: string; usuario: string; senha: string; provisoria: boolean; aoFechar: () => void }) {
    const texto = `Painel CAVA Tracker\nEndereço: ${location.origin}\nLogin: ${usuario}\nSenha${provisoria ? " provisória" : ""}: ${senha}`;

    return (
        <Modal titulo={titulo} largura={460} aoFechar={aoFechar}>
            <p className="muted">Passe estes dados para a pessoa. A senha não aparece de novo depois de fechar.</p>
            <div className="usu-acesso">
                <div><span className="muted">Endereço</span><b className="mono">{location.origin}</b></div>
                <div><span className="muted">Login</span><b className="mono">{usuario}</b></div>
                <div><span className="muted">Senha</span><b className="mono">{senha}</b></div>
            </div>
            {provisoria && <p className="muted pequeno">No primeiro acesso, o painel pede uma senha nova.</p>}
            <div className="modal-acoes">
                <button className="botao secundario" type="button" onClick={() => void copiar(texto)}>Copiar tudo</button>
                <button className="botao" type="button" onClick={aoFechar}>Pronto</button>
            </div>
        </Modal>
    );
}

function ModalRedefinir({ conta, aoFechar, aoSalvar }: { conta: Conta; aoFechar: () => void; aoSalvar: (c: Conta, senha: string, provisoria: boolean) => void }) {
    const [senha, setSenha] = useState(gerarSenha);
    const [exigirTroca, setExigirTroca] = useState(true);
    const [erro, setErro] = useState<string | null>(null);
    const [enviando, setEnviando] = useState(false);

    async function salvar(evento: FormEvent) {
        evento.preventDefault();

        if (senha.length < 8) return setErro("A senha deve ter pelo menos 8 caracteres.");

        setEnviando(true);
        setErro(null);

        try {
            const nova = await api.post<Conta>(`/admin/api/usuarios/${encodeURIComponent(conta.usuario)}/senha`, { senha, exigirTroca });

            aoSalvar(nova, senha, exigirTroca);
        } catch (falha) {
            setErro((falha as Error).message);
            setEnviando(false);
        }
    }

    return (
        <Modal titulo={`Redefinir a senha de ${nomeDe(conta)}`} largura={460} aoFechar={aoFechar}>
            <form onSubmit={salvar}>
                <p className="muted">Para quem esqueceu a senha. As sessões abertas dessa conta são encerradas.</p>
                <div className="campo">
                    <span>Senha nova</span>
                    <CampoSenha valor={senha} aoMudar={setSenha} />
                    <label className="usu-check">
                        <input type="checkbox" checked={exigirTroca} onChange={(e) => setExigirTroca(e.target.checked)} />
                        Provisória: pedir uma senha nova no próximo acesso
                    </label>
                </div>
                {erro && <p className="aviso erro">{erro}</p>}
                <div className="modal-acoes">
                    <button className="botao secundario" type="button" onClick={aoFechar}>Cancelar</button>
                    <button className="botao" type="submit" disabled={enviando}>{enviando && <span className="girando pequeno" />} Redefinir senha</button>
                </div>
            </form>
        </Modal>
    );
}

// ------------------------------------------------------------------
// ABAS DO DETALHE
// ------------------------------------------------------------------

function AbaConta({ conta, eu, aoMudar, aoExcluir, aoAcesso }: {
    conta: Conta;
    eu: boolean;
    aoMudar: (c: Conta) => void;
    aoExcluir: () => void;
    aoAcesso: (titulo: string, senha: string, provisoria: boolean) => void;
}) {
    const [nome, setNome] = useState(conta.nome);
    const [perfil, setPerfil] = useState(conta.perfil);
    const [salvando, setSalvando] = useState(false);
    const [redefinindo, setRedefinindo] = useState(false);

    useEffect(() => {
        setNome(conta.nome);
        setPerfil(conta.perfil);
    }, [conta.usuario, conta.nome, conta.perfil]);

    const travado = conta.principal || eu;
    const mudou = nome.trim() !== conta.nome || perfil !== conta.perfil;

    async function enviar(corpo: Record<string, unknown>, sucesso: string) {
        setSalvando(true);

        try {
            const nova = await api.put<Conta>(`/admin/api/usuarios/${encodeURIComponent(conta.usuario)}`, corpo);

            aoMudar(nova);
            avisar(sucesso, { tom: "ok" });

            if (eu) carregarPerfil().catch(() => {});
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Usuários" });
        } finally {
            setSalvando(false);
        }
    }

    async function salvar(evento: FormEvent) {
        evento.preventDefault();

        if (perfil !== conta.perfil) {
            const sim = await confirmar(
                perfil === "admin"
                    ? { titulo: "Tornar administrador", mensagem: `${nomeDe(conta)} passa a ver todos os rastreadores, mexer no servidor e gerenciar os usuários. As sessões abertas dessa conta são encerradas.`, confirmar: "Tornar administrador" }
                    : { titulo: "Tirar de administrador", mensagem: `${nomeDe(conta)} perde a administração e passa a ver só os rastreadores da lista dele, com as permissões da aba Permissões. As sessões abertas são encerradas.`, confirmar: "Tirar de administrador", perigo: true }
            );

            if (!sim) return;
        }

        await enviar({ nome: nome.trim(), perfil }, "Conta atualizada.");
    }

    async function alternarBloqueio() {
        if (conta.ativo) {
            const sim = await confirmar({
                titulo: "Bloquear usuário",
                mensagem: `${nomeDe(conta)} não consegue mais entrar, e as sessões abertas caem na hora. Dá para desbloquear depois.`,
                confirmar: "Bloquear",
                perigo: true,
            });

            if (!sim) return;
        }

        await enviar({ ativo: !conta.ativo }, conta.ativo ? "Usuário bloqueado." : "Usuário desbloqueado.");
    }

    async function encerrarSessoes() {
        try {
            const r = await api.post<{ encerradas: number; usuario: Conta }>(`/admin/api/usuarios/${encodeURIComponent(conta.usuario)}/encerrar-sessoes`);

            aoMudar(r.usuario);
            avisar(`${r.encerradas} ${r.encerradas === 1 ? "sessão encerrada" : "sessões encerradas"}.`, { tom: "ok" });
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Usuários" });
        }
    }

    const linha = (rotulo: string, valor: ReactNode) => (
        <div className="detalhes-linha"><span className="muted">{rotulo}</span><span className="detalhes-valor"><b>{valor}</b></span></div>
    );

    return (
        <>
            <form className="usu-form" onSubmit={salvar}>
                <label className="campo">
                    <span>Nome</span>
                    <input maxLength={60} placeholder={conta.usuario} value={nome} onChange={(e) => setNome(e.target.value)} />
                </label>
                <label className="campo">
                    <span>Perfil</span>
                    <select value={perfil} disabled={travado} onChange={(e) => setPerfil(e.target.value as Conta["perfil"])}>
                        <option value="usuario">Usuário</option>
                        <option value="admin">Administrador</option>
                    </select>
                    {conta.principal ? <small>O usuário principal é sempre administrador.</small> : eu ? <small>Você não pode mudar o próprio perfil.</small> : null}
                </label>
                <div className="usu-acoes-direita">
                    <button className="botao" type="submit" disabled={salvando || !mudou}>{salvando && <span className="girando pequeno" />} Salvar</button>
                </div>
            </form>

            <div className="usu-info">
                {linha("Login", <span className="mono">{conta.usuario}</span>)}
                {linha("Criado em", `${dataCompleta(conta.criadoEm)}${conta.criadoPor ? ` · por ${conta.criadoPor}` : ""}`)}
                {linha("Último acesso", conta.ultimoAcessoEm ? `${dataCompleta(conta.ultimoAcessoEm)} (${formatarHaQuanto(conta.ultimoAcessoEm)})` : "nunca entrou")}
                {linha(
                    "Sessões abertas",
                    conta.sessoes ? `${conta.sessoes} · atividade ${formatarHaQuanto(conta.ultimaAtividadeEm)}` : "nenhuma"
                )}
                {linha("Senha alterada em", conta.senhaAlteradaEm ? dataCompleta(conta.senhaAlteradaEm) : "—")}
            </div>

            <div className="usu-acoes">
                <button className="botao secundario compacto" type="button" onClick={() => setRedefinindo(true)}>
                    <Icone nome="cadeado" classe="pequeno" /> Redefinir senha
                </button>
                <button className="botao secundario compacto" type="button" disabled={eu || conta.sessoes === 0} onClick={() => void encerrarSessoes()} title={eu ? "Para sair, use Sair" : undefined}>
                    <Icone nome="sair" classe="pequeno" /> Encerrar sessões
                </button>
                <button className="botao secundario compacto" type="button" disabled={travado || salvando} onClick={() => void alternarBloqueio()}>
                    <Icone nome="bloqueio" classe="pequeno" /> {conta.ativo ? "Bloquear" : "Desbloquear"}
                </button>
                <button className="botao perigo compacto" type="button" disabled={travado} onClick={aoExcluir}>
                    <Icone nome="apagar" classe="pequeno" /> Excluir
                </button>
            </div>
            {travado && <p className="muted pequeno">{conta.principal ? "O usuário principal não pode ser bloqueado nem excluído." : "Você não pode bloquear nem excluir a própria conta."}</p>}

            {redefinindo && (
                <ModalRedefinir
                    conta={conta}
                    aoFechar={() => setRedefinindo(false)}
                    aoSalvar={(nova, senha, provisoria) => {
                        setRedefinindo(false);
                        aoMudar(nova);
                        aoAcesso(`Senha de ${nomeDe(nova)} redefinida`, senha, provisoria);
                    }}
                />
            )}
        </>
    );
}

function AbaPermissoes({ conta, aoMudar }: { conta: Conta; aoMudar: (c: Conta) => void }) {
    const [p, setP] = useState<Permissoes>(conta.permissoes);
    const [salvando, setSalvando] = useState(false);

    useEffect(() => setP(conta.permissoes), [conta.usuario, conta.permissoes]);

    if (conta.perfil === "admin") {
        return (
            <div className="usu-aviso">
                <Icone nome="vigilante" />
                <div>
                    <b>Administradores podem tudo</b>
                    <p className="muted">Veem todos os rastreadores do servidor, usam todos os comandos e acessam as telas Servidor e Usuários. Para limitar, mude o perfil para Usuário na aba Conta.</p>
                </div>
            </div>
        );
    }

    const mudou = !mesmasPermissoes(p, conta.permissoes);

    async function salvar() {
        setSalvando(true);

        try {
            aoMudar(await api.put<Conta>(`/admin/api/usuarios/${encodeURIComponent(conta.usuario)}`, { permissoes: p }));
            avisar("Permissões salvas. Valem na hora, sem precisar sair e entrar de novo.", { tom: "ok" });
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Permissões" });
        } finally {
            setSalvando(false);
        }
    }

    return (
        <>
            <h3 className="usu-subtitulo">Modelos</h3>
            <EscolhaModelo atual={p} aoEscolher={setP} />

            <h3 className="usu-subtitulo">Ajuste fino</h3>
            <div className="usu-permissoes">
                {ITENS.map((item) => (
                    <div key={item.chave} className="usu-permissao">
                        <div>
                            <b>{item.titulo}</b>
                            <p className="muted">{item.ajuda}</p>
                        </div>
                        <Interruptor ligado={p[item.chave]} rotulo={item.titulo} aoMudar={(v) => setP({ ...p, [item.chave]: v })} />
                    </div>
                ))}

                <div className="usu-permissao coluna">
                    <div>
                        <b>Comandos ao rastreador</b>
                        <p className="muted">{NIVEIS.find(([n]) => n === p.comandos)?.[2]}</p>
                    </div>
                    <div className="usu-segmentos">
                        {NIVEIS.map(([nivel, rotulo]) => (
                            <button key={nivel} type="button" className={p.comandos === nivel ? "ativo" : ""} onClick={() => setP({ ...p, comandos: nivel })}>{rotulo}</button>
                        ))}
                    </div>
                </div>
            </div>

            <div className="usu-resumo">
                <span className="muted">O que aparece para {nomeDe(conta)}:</span> {oQueAparece(p).join(" · ")}.
            </div>

            <div className="usu-acoes-direita">
                {mudou && <button className="botao secundario" type="button" onClick={() => setP(conta.permissoes)}>Desfazer</button>}
                <button className="botao" type="button" disabled={!mudou || salvando} onClick={() => void salvar()}>
                    {salvando && <span className="girando pequeno" />} Salvar permissões
                </button>
            </div>
        </>
    );
}

function AbaRastreadores({ conta, disponiveis, maximo, aoMudar }: { conta: Conta; disponiveis: RastreadorDoServidor[]; maximo: number; aoMudar: (c: Conta) => void }) {
    const [escolha, setEscolha] = useState("");
    const [imei, setImei] = useState("");
    const [nome, setNome] = useState("");
    const [editando, setEditando] = useState<{ id: string; nome: string } | null>(null);
    const [enviando, setEnviando] = useState(false);

    const naLista = new Set(conta.rastreadores.map((t) => t.imei));
    const livres = disponiveis.filter((t) => !naLista.has(t.imei));
    const situacao = new Map(disponiveis.map((t) => [t.imei, t]));
    const base = `/admin/api/usuarios/${encodeURIComponent(conta.usuario)}/rastreadores`;

    function escolher(valor: string) {
        setEscolha(valor);

        const t = disponiveis.find((d) => d.imei === valor);

        setImei(t ? t.imeiExibicao : "");
        setNome(t?.nome || "");
    }

    async function adicionar(evento: FormEvent) {
        evento.preventDefault();

        setEnviando(true);

        try {
            aoMudar(await api.post<Conta>(base, { nome: nome.trim(), imei: imei.trim() }));
            setEscolha("");
            setImei("");
            setNome("");
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Rastreadores" });
        } finally {
            setEnviando(false);
        }
    }

    async function renomear(item: RastreadorDaConta, novoNome: string) {
        try {
            aoMudar(await api.put<Conta>(`${base}/${encodeURIComponent(item.id)}`, { nome: novoNome.trim(), imei: item.imei }));
            setEditando(null);
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Rastreadores" });
        }
    }

    async function remover(item: RastreadorDaConta) {
        const sim = await confirmar({
            titulo: "Tirar rastreador",
            mensagem: `${nomeDe(conta)} deixa de ver "${item.nome}". O histórico continua no servidor.`,
            confirmar: "Tirar",
            perigo: true,
        });

        if (!sim) return;

        try {
            aoMudar(await api.del<Conta>(`${base}/${encodeURIComponent(item.id)}`));
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Rastreadores" });
        }
    }

    return (
        <>
            {conta.perfil === "admin" ? (
                <p className="aviso info">Administradores veem todos os rastreadores do servidor. Esta é a lista que aparece no Início e no Mapa dele.</p>
            ) : (
                <p className="muted pequeno">
                    {conta.permissoes.rastreadores
                        ? "Ele também pode montar a própria lista (permissão ligada)."
                        : "Só o administrador muda esta lista (a permissão de montar a própria lista está desligada)."}
                </p>
            )}

            {conta.rastreadores.length === 0 ? (
                <p className="muted usu-vazio">Nenhum rastreador. Ele não vê nada no mapa até você adicionar.</p>
            ) : (
                <table className="tabela-dados">
                    <thead><tr><th>Nome</th><th>IMEI</th><th>Situação</th><th className="acoes-linha" /></tr></thead>
                    <tbody>
                        {conta.rastreadores.map((item) => {
                            const s = situacao.get(item.imei);

                            return (
                                <tr key={item.id}>
                                    <td>
                                        {editando?.id === item.id ? (
                                            <form className="usu-renomear" onSubmit={(e) => { e.preventDefault(); void renomear(item, editando.nome); }}>
                                                <input autoFocus maxLength={25} value={editando.nome} onChange={(e) => setEditando({ id: item.id, nome: e.target.value })} />
                                                <button className="botao compacto" type="submit">OK</button>
                                                <button className="botao secundario compacto" type="button" onClick={() => setEditando(null)}>Cancelar</button>
                                            </form>
                                        ) : (
                                            <b>{item.nome}</b>
                                        )}
                                    </td>
                                    <td className="mono-pequeno nowrap">{item.imeiExibicao}</td>
                                    <td className="nowrap">
                                        {s ? <span className={`selo ${s.online ? "tom-ok" : "tom-neutral"}`}>{s.online ? "Online" : s.lastSeen ? `Offline · ${formatarHaQuanto(s.lastSeen)}` : "Nunca conectou"}</span> : <span className="selo tom-neutral">Desconhecido</span>}
                                    </td>
                                    <td className="acoes-linha">
                                        <button className="botao-icone" type="button" title="Renomear" onClick={() => setEditando({ id: item.id, nome: item.nome })}><Icone nome="editar" /></button>
                                        <button className="botao-icone perigo" type="button" title="Tirar da lista" onClick={() => void remover(item)}><Icone nome="apagar" /></button>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            )}

            <form className="usu-adicionar" onSubmit={adicionar}>
                <h3 className="usu-subtitulo">Adicionar <span className="contador">{conta.rastreadores.length} de {maximo}</span></h3>
                <label className="campo">
                    <span>Rastreador do servidor</span>
                    <select value={escolha} onChange={(e) => escolher(e.target.value)}>
                        <option value="">{livres.length ? "Escolha um rastreador…" : "Todos os do servidor já estão na lista"}</option>
                        {livres.map((t) => (
                            <option key={t.imei} value={t.imei}>{`${t.nome || "Sem nome"} · ${t.imeiExibicao}${t.online ? " · online" : ""}`}</option>
                        ))}
                    </select>
                    <small>Ou digite o IMEI de um rastreador que ainda não se conectou.</small>
                </label>
                <div className="usu-duas">
                    <label className="campo">
                        <span>IMEI</span>
                        <input inputMode="numeric" maxLength={16} placeholder="15 dígitos" value={imei} onChange={(e) => { setImei(e.target.value.replace(/\D/g, "")); setEscolha(""); }} />
                    </label>
                    <label className="campo">
                        <span>Nome</span>
                        <input maxLength={25} placeholder="ex.: Moto do João" value={nome} onChange={(e) => setNome(e.target.value)} />
                    </label>
                </div>
                <div className="usu-acoes-direita">
                    <button className="botao" type="submit" disabled={enviando || !imei || !nome.trim() || conta.rastreadores.length >= maximo}>
                        {enviando ? <span className="girando pequeno" /> : <Icone nome="mais" classe="pequeno" />} Adicionar
                    </button>
                </div>
            </form>
        </>
    );
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export function Usuarios({ usuario, visivel }: { usuario: Usuario; visivel: boolean }) {
    const [contas, setContas] = useState<Conta[] | null>(null);
    const [disponiveis, setDisponiveis] = useState<RastreadorDoServidor[]>([]);
    const [maximo, setMaximo] = useState(50);
    const [erro, setErro] = useState<string | null>(null);

    const [busca, setBusca] = useState("");
    const [filtro, setFiltro] = useState<Filtro>("todos");
    const [escolhido, setEscolhido] = useState<string | null>(null);
    const [aba, setAba] = useState<Aba>("conta");

    const [novoAberto, setNovoAberto] = useState(false);
    const [acesso, setAcesso] = useState<{ titulo: string; usuario: string; senha: string; provisoria: boolean } | null>(null);

    useRelogio(30 * 1000, visivel);

    async function carregar() {
        try {
            const [lista, servidor] = await Promise.all([
                api.get<{ usuarios: Conta[]; maxRastreadores: number }>("/admin/api/usuarios"),
                api.get<{ rastreadores: RastreadorDoServidor[] }>("/admin/api/usuarios/rastreadores"),
            ]);

            setContas(lista.usuarios);
            setMaximo(lista.maxRastreadores || 50);
            setDisponiveis(servidor.rastreadores);
            setErro(null);
        } catch (falha) {
            setErro((falha as Error).message);
        }
    }

    useEffect(() => {
        if (!visivel) return;

        void carregar();

        const timer = setInterval(() => void carregar(), ATUALIZAR_MS);

        return () => clearInterval(timer);
    }, [visivel]);

    function trocarConta(nova: Conta) {
        setContas((lista) => (lista ? lista.map((c) => (c.usuario === nova.usuario ? nova : c)) : lista));
    }

    async function excluir(conta: Conta) {
        const sim = await confirmar({
            titulo: "Excluir usuário",
            mensagem: `Excluir a conta "${conta.usuario}"${conta.nome ? ` (${conta.nome})` : ""}? Ela não entra mais e a lista de rastreadores dela é apagada. O histórico dos rastreadores continua no servidor. Não dá para desfazer.`,
            confirmar: "Excluir",
            perigo: true,
        });

        if (!sim) return;

        try {
            await api.del(`/admin/api/usuarios/${encodeURIComponent(conta.usuario)}`);
            setContas((lista) => (lista ? lista.filter((c) => c.usuario !== conta.usuario) : lista));
            setEscolhido(null);
            avisar(`Usuário ${conta.usuario} excluído.`, { tom: "ok" });
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Usuários" });
        }
    }

    const lista = contas || [];
    const termo = busca.trim().toLowerCase();

    const visiveis = lista.filter((c) => {
        if (filtro === "admin" && c.perfil !== "admin") return false;
        if (filtro === "usuario" && c.perfil !== "usuario") return false;
        if (filtro === "bloqueados" && c.ativo) return false;
        if (filtro === "online" && c.sessoes === 0) return false;

        return !termo || c.usuario.toLowerCase().includes(termo) || c.nome.toLowerCase().includes(termo);
    });

    const conta = lista.find((c) => c.usuario === escolhido) || null;
    const eu = (c: Conta) => c.usuario.toLowerCase() === usuario.usuario.toLowerCase();

    const indicadores: { rotulo: string; valor: number; icone: NomeIcone; tom: string }[] = [
        { rotulo: "Contas", valor: lista.length, icone: "usuarios", tom: "neutral" },
        { rotulo: "Administradores", valor: lista.filter((c) => c.perfil === "admin").length, icone: "vigilante", tom: "ok" },
        { rotulo: "Online agora", valor: lista.filter((c) => c.sessoes > 0).length, icone: "online", tom: "ok" },
        { rotulo: "Bloqueados", valor: lista.filter((c) => !c.ativo).length, icone: "bloqueio", tom: "danger" },
    ];

    return (
        <>
            <div className="tela-cabecalho">
                <div>
                    <h1>Usuários</h1>
                    <p className="muted">Contas do painel: perfil, o que cada uma pode ver e fazer e quais rastreadores enxerga.</p>
                </div>
                <div className="cabecalho-acoes">
                    <button className="botao" type="button" disabled={!contas} onClick={() => setNovoAberto(true)}>
                        <Icone nome="mais" /> Novo usuário
                    </button>
                </div>
            </div>

            {erro && <p className="aviso erro">Não consegui carregar os usuários: {erro}</p>}

            <div className="indicadores">
                {indicadores.map((b) => (
                    <div key={b.rotulo} className="cartao indicador">
                        <span className={`indicador-icone tom-${b.tom}`}><Icone nome={b.icone} /></span>
                        <div>
                            <div className="indicador-valor">{contas ? b.valor : "—"}</div>
                            <div className="indicador-rotulo muted">{b.rotulo}</div>
                        </div>
                    </div>
                ))}
            </div>

            <div className="usu-grade">
                <section className="cartao usu-lista">
                    <div className="painel-cabeca usu-filtros">
                        <div className="usu-segmentos pequenos">
                            {FILTROS.map(([id, rotulo]) => (
                                <button key={id} type="button" className={filtro === id ? "ativo" : ""} onClick={() => setFiltro(id)}>{rotulo}</button>
                            ))}
                        </div>
                        <label className="busca">
                            <Icone nome="busca" classe="pequeno" />
                            <input type="search" placeholder="Buscar por nome ou login" aria-label="Buscar usuário" value={busca} onChange={(e) => setBusca(e.target.value)} />
                        </label>
                    </div>

                    {!contas ? (
                        !erro && <div className="girando" />
                    ) : (
                        <div className="tabela-rolagem">
                            <table className="tabela-dados">
                                <thead>
                                    <tr><th>Usuário</th><th>Perfil</th><th>Situação</th><th className="num">Rastreadores</th><th>Último acesso</th></tr>
                                </thead>
                                <tbody>
                                    {visiveis.length === 0 ? (
                                        <tr><td colSpan={5} className="muted centro">Nenhum usuário encontrado.</td></tr>
                                    ) : (
                                        visiveis.map((c) => {
                                            const s = situacaoDe(c);

                                            return (
                                                <tr key={c.usuario} className={`clicavel ${escolhido === c.usuario ? "selecionada" : ""}`} onClick={() => setEscolhido(c.usuario)}>
                                                    <td>
                                                        <div className="usu-celula">
                                                            <Avatar nome={nomeDe(c)} foto={c.foto} tamanho={34} />
                                                            <div>
                                                                <b>{nomeDe(c)}{eu(c) && <span className="muted"> (você)</span>}</b>
                                                                <div className="muted mono-pequeno">{c.usuario}</div>
                                                            </div>
                                                        </div>
                                                    </td>
                                                    <td className="nowrap">
                                                        <span className={`selo ${c.perfil === "admin" ? "tom-ok" : "tom-neutral"}`}>{c.perfil === "admin" ? "Administrador" : "Usuário"}</span>
                                                        {c.principal && <span className="selo tom-warn usu-principal">Principal</span>}
                                                    </td>
                                                    <td className="nowrap">
                                                        <span className={`selo tom-${s.tom}`}>{s.rotulo}</span>
                                                        {c.sessoes > 0 && <span className="usu-online" title={`${c.sessoes} ${c.sessoes === 1 ? "sessão aberta" : "sessões abertas"}`}><span className="bolinha" /> online</span>}
                                                    </td>
                                                    <td className="num">{c.perfil === "admin" ? <span className="muted">Todos</span> : c.rastreadores.length}</td>
                                                    <td className="nowrap">{c.ultimoAcessoEm ? formatarHaQuanto(c.ultimoAcessoEm) : <span className="muted">nunca</span>}</td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {contas && <p className="muted tabela-rodape">{visiveis.length === lista.length ? `${lista.length} ${lista.length === 1 ? "conta" : "contas"}` : `${visiveis.length} de ${lista.length} contas`}</p>}
                </section>

                <aside className="cartao usu-detalhe">
                    {!conta ? (
                        <div className="usu-vazio">
                            <div className="avatar grande"><Icone nome="usuarios" /></div>
                            <p className="muted">Escolha um usuário na lista para ver a conta, as permissões e os rastreadores.</p>
                        </div>
                    ) : (
                        <>
                            <div className="usu-topo">
                                <Avatar nome={nomeDe(conta)} foto={conta.foto} tamanho={56} />
                                <div>
                                    <h2>{nomeDe(conta)}</h2>
                                    <div className="muted mono-pequeno">{conta.usuario}</div>
                                    <div className="selos">
                                        <span className={`selo ${conta.perfil === "admin" ? "tom-ok" : "tom-neutral"}`}>{conta.perfil === "admin" ? "Administrador" : "Usuário"}</span>
                                        {conta.principal && <span className="selo tom-warn">Principal</span>}
                                        <span className={`selo tom-${situacaoDe(conta).tom}`}>{situacaoDe(conta).rotulo}</span>
                                    </div>
                                </div>
                            </div>

                            <div className="abas-linha">
                                {ABAS.map(([id, rotulo, icone]) => (
                                    <button key={id} type="button" className={`aba-linha ${aba === id ? "ativa" : ""}`} onClick={() => setAba(id)}>
                                        <Icone nome={icone} classe="pequeno" /> {rotulo}
                                        {id === "rastreadores" && <span className="contador">{conta.rastreadores.length}</span>}
                                    </button>
                                ))}
                            </div>

                            <div className="usu-aba">
                                {aba === "conta" && (
                                    <AbaConta
                                        conta={conta}
                                        eu={eu(conta)}
                                        aoMudar={trocarConta}
                                        aoExcluir={() => void excluir(conta)}
                                        aoAcesso={(titulo, senha, provisoria) => setAcesso({ titulo, usuario: conta.usuario, senha, provisoria })}
                                    />
                                )}
                                {aba === "permissoes" && <AbaPermissoes conta={conta} aoMudar={trocarConta} />}
                                {aba === "rastreadores" && <AbaRastreadores conta={conta} disponiveis={disponiveis} maximo={maximo} aoMudar={trocarConta} />}
                            </div>
                        </>
                    )}
                </aside>
            </div>

            {novoAberto && (
                <ModalNovo
                    disponiveis={disponiveis}
                    aoFechar={() => setNovoAberto(false)}
                    aoCriar={(nova, senha, avisos) => {
                        setNovoAberto(false);
                        setContas((atual) => [...(atual || []), nova]);
                        setEscolhido(nova.usuario);
                        setAba("conta");
                        setAcesso({ titulo: `Usuário ${nova.usuario} criado`, usuario: nova.usuario, senha, provisoria: nova.trocarSenha });

                        if (avisos.length) avisar(`Alguns rastreadores não entraram: ${avisos.join("; ")}`, { tom: "alerta", duracaoMs: 10000 });
                    }}
                />
            )}

            {acesso && <ModalAcesso {...acesso} aoFechar={() => setAcesso(null)} />}
        </>
    );
}
