// web/src/componentes/Moldura.tsx
//
// Moldura do painel: menu lateral numa lista só, sem títulos de seção
// (Drawer do app; gaveta no celular), barra do topo com o caminho da
// página, indicadores (ao vivo, Vigilante) e o usuário, e as abas de
// baixo no celular. Clicar no usuário (canto de cima) abre o menu dele:
// Perfil (foto, nome e senha), Configurações e Sair.
//
// O botão ☰ do topo recolhe o menu lateral para uma faixa só com os
// ícones (no computador; fica salvo no navegador) ou abre a gaveta (no
// celular).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useEstado } from "../estado";
import { Icone } from "../icones";
import { nomeDeExibicao, usePerfil, usePermissoes } from "../perfil";
import { irPara, TELAS, telasDo, type Tela } from "../rotas";
import { sair, type Usuario } from "../sessao";
import { useVigilante } from "../vigilante";
import { Avatar } from "./Avatar";

const CHAVE_MENU = "cc_menu";

// Mesmo limite do CSS (app.css): até aqui o menu é gaveta.
const CELULAR = "(max-width: 899px)";

function lerRecolhido() {
    try {
        return localStorage.getItem(CHAVE_MENU) === "recolhido";
    } catch {
        return false;
    }
}

function MenuUsuario({ usuario }: { usuario: Usuario }) {
    const [aberto, setAberto] = useState(false);
    const caixa = useRef<HTMLDivElement>(null);
    const perfil = usePerfil();
    const nome = nomeDeExibicao(perfil, usuario);
    const papel = usuario.perfil === "admin" ? "Administrador" : "Usuário";

    // Fecha com Esc ou clique fora.
    useEffect(() => {
        if (!aberto) return;

        function tecla(evento: KeyboardEvent) {
            if (evento.key === "Escape") setAberto(false);
        }

        function clique(evento: MouseEvent) {
            if (caixa.current && !caixa.current.contains(evento.target as Node)) setAberto(false);
        }

        document.addEventListener("keydown", tecla);
        document.addEventListener("mousedown", clique);

        return () => {
            document.removeEventListener("keydown", tecla);
            document.removeEventListener("mousedown", clique);
        };
    }, [aberto]);

    function ir(rota: string) {
        setAberto(false);
        irPara(rota);
    }

    return (
        <div ref={caixa} className="usuario-topo">
            <button className="usuario-botao" type="button" aria-haspopup="menu" aria-expanded={aberto} title="Perfil e conta" onClick={() => setAberto((a) => !a)}>
                <Avatar nome={nome} foto={perfil?.foto} />
                <span className="usuario-texto so-computador">
                    <b>{nome}</b>
                    <small>{papel}</small>
                </span>
                <span className={`girar so-computador ${aberto ? "aberto" : ""}`}><Icone nome="abaixo" classe="pequeno" /></span>
            </button>

            {aberto && (
                <div className="usuario-menu cartao" role="menu">
                    <div className="usuario-menu-cabeca">
                        <Avatar nome={nome} foto={perfil?.foto} tamanho={44} />
                        <div>
                            <b>{nome}</b>
                            <small className="muted">{usuario.usuario} · {papel}</small>
                        </div>
                    </div>
                    <button className="usuario-menu-item" type="button" role="menuitem" onClick={() => ir("perfil")}>
                        <Icone nome="usuario" /> Perfil
                        <small className="muted">Foto, nome e senha</small>
                    </button>
                    <button className="usuario-menu-item" type="button" role="menuitem" onClick={() => ir("configuracoes")}>
                        <Icone nome="configuracoes" /> Configurações
                    </button>
                    <button className="usuario-menu-item sair" type="button" role="menuitem" onClick={sair}>
                        <Icone nome="sair" /> Sair
                    </button>
                </div>
            )}
        </div>
    );
}

interface PropsMoldura {
    usuario: Usuario;
    tela: Tela;
    children: ReactNode;
}

export function Moldura({ usuario, tela, children }: PropsMoldura) {
    const [menuAberto, setMenuAberto] = useState(false);
    const [recolhido, setRecolhido] = useState(lerRecolhido);
    const permissoes = usePermissoes();
    const telas = telasDo(usuario, permissoes);
    const { conectado } = useEstado();
    const vigilante = useVigilante();
    const admin = usuario.perfil === "admin";

    const fecharMenu = () => setMenuAberto(false);

    /** ☰: gaveta no celular; no computador, recolhe ou abre o menu. */
    function alternarMenu() {
        if (window.matchMedia(CELULAR).matches) {
            setMenuAberto(true);
            return;
        }

        const novo = !recolhido;

        setRecolhido(novo);

        try {
            localStorage.setItem(CHAVE_MENU, novo ? "recolhido" : "aberto");
        } catch {
            /* ignora */
        }
    }

    return (
        <div className={`moldura ${menuAberto ? "menu-aberto" : ""} ${recolhido ? "menu-recolhido" : ""}`}>
            <aside className="menu" aria-label="Menu">
                <div className="menu-topo">
                    <div className="menu-identidade">
                        <span className="marca"><span className="cava">CAVA</span><span className="marca-resto"> Tracker</span></span>
                        <span className="menu-usuario" title="Usuário conectado">{usuario.usuario}{admin ? " · admin" : ""}</span>
                    </div>
                    <button className="botao-icone so-celular" type="button" aria-label="Fechar menu" onClick={fecharMenu}>
                        <Icone nome="fechar" />
                    </button>
                </div>

                <nav className="menu-itens">
                    {telas.filter((t) => t.menu !== false).map((t) => (
                        <a key={t.rota} className={`menu-item ${t.rota === tela.rota ? "ativo" : ""}`} href={`#/${t.rota}`} title={recolhido ? t.titulo : undefined} onClick={fecharMenu}>
                            <Icone nome={t.icone} />
                            <span>{t.titulo}</span>
                        </a>
                    ))}
                </nav>

                <div className="menu-rodape">
                    <button className="menu-item sair" type="button" title={recolhido ? "Sair" : undefined} onClick={sair}>
                        <Icone nome="sair" />
                        <span>Sair</span>
                    </button>
                </div>
            </aside>

            <div className="sombra-menu" onClick={fecharMenu} />

            <div className="principal">
                <header className="topo">
                    <button
                        className="botao-icone botao-menu"
                        type="button"
                        aria-label={recolhido ? "Abrir o menu" : "Recolher o menu"}
                        title={recolhido ? "Abrir o menu" : "Recolher o menu"}
                        aria-expanded={!recolhido}
                        onClick={alternarMenu}
                    >
                        <Icone nome="menu" />
                    </button>
                    <span className="marca so-celular"><span className="cava">CAVA</span> Tracker</span>
                    <div className="caminho so-computador">
                        <span className="muted">{tela.secao}</span> <span className="migalha">/</span> {tela.titulo}
                    </div>
                    <span className="espaco" />
                    {vigilante && (
                        <button className="selo tom-warn pilula" type="button" title="Modo Vigilante ligado" onClick={() => irPara("mapa")}>
                            <Icone nome="vigilante" classe="pequeno" />Vigilante: {vigilante.nome}
                        </button>
                    )}
                    <span
                        className={`selo ${conectado ? "tom-ok" : "tom-warn"}`}
                        title={conectado ? "Recebendo as posições na hora (WebSocket)" : "Sem conexão em tempo real; atualizando a cada 10 s"}
                    >
                        <span className="bolinha" />
                        {conectado ? "Ao vivo" : "Reconectando…"}
                    </span>
                    <MenuUsuario usuario={usuario} />
                </header>

                <main className="conteudo">{children}</main>

                <nav className="abas-baixo so-celular" aria-label="Abas">
                    {TELAS.filter((t) => t.abas && (!t.permite || usuario.perfil === "admin" || t.permite(permissoes))).map((t) => (
                        <a key={t.rota} className={`aba-baixo ${t.rota === tela.rota ? "ativo" : ""}`} href={`#/${t.rota}`}>
                            <Icone nome={t.icone} />
                            <span>{t.titulo}</span>
                        </a>
                    ))}
                </nav>
            </div>
        </div>
    );
}
