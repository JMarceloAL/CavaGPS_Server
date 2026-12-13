// web/src/App.tsx
//
// Painel web: a versão para navegador do aplicativo CAVA-Tracker-j16,
// sem as funções SMS. Monta a moldura (menu lateral = Drawer do app,
// abas de baixo no celular, temas) e troca as telas pelo endereço.
//
// Uma tela, depois de aberta, continua montada (só escondida): o mapa
// não é recriado a cada visita e a tela Servidor (admin, montada desde
// o início) vai guardando eventos e terminal.

import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Moldura } from "./componentes/Moldura";
import { CamadaDeAvisos } from "./componentes/ui";
import { iniciar } from "./estado";
import { carregarPerfil } from "./perfil";
import { telasDo, useRota } from "./rotas";
import type { Usuario } from "./sessao";
import { Comandos } from "./telas/Comandos";
import { Configuracoes } from "./telas/Configuracoes";
import { EmBreve } from "./telas/EmBreve";
import { Info } from "./telas/Info";
import { Inicio } from "./telas/Inicio";
import { Perfil } from "./telas/Perfil";
import { Servidor } from "./telas/Servidor";
import { Usuarios } from "./telas/Usuarios";

// O perfil (nome, foto e permissões) é relido de tempos em tempos: o que o
// admin mudar na tela Usuários chega sem recarregar a página.
const RELER_PERFIL_MS = 60 * 1000;

// As telas com mapa (MapLibre, ~1 MB) só são baixadas quando abrem.
const Mapa = lazy(() => import("./telas/Mapa"));
const Historico = lazy(() => import("./telas/Historico"));
const Relatorios = lazy(() => import("./telas/Relatorios"));
const Alertas = lazy(() => import("./telas/Alertas"));

export function App({ usuario }: { usuario: Usuario }) {
    const [pronto, setPronto] = useState(false);
    const [falha, setFalha] = useState<string | null>(null);
    const tela = useRota(usuario);
    const admin = usuario.perfil === "admin";

    // Telas já abertas (continuam montadas). Servidor nasce montada para o admin.
    const [abertas, setAbertas] = useState<Set<string>>(() => new Set(admin ? ["servidor"] : []));

    useEffect(() => {
        // Sem o perfil (servidor antigo), fica o usuário de login, as
        // iniciais e tudo liberado no painel.
        Promise.all([iniciar(), carregarPerfil().catch(() => {})])
            .then(() => setPronto(true))
            .catch((erro: Error) => setFalha(erro.message));

        const timer = setInterval(() => carregarPerfil().catch(() => {}), RELER_PERFIL_MS);

        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        setAbertas((atual) => (atual.has(tela.rota) ? atual : new Set(atual).add(tela.rota)));
        document.title = `${tela.titulo} · CAVA Tracker`;
    }, [tela]);

    function conteudo(rota: string, visivel: boolean): ReactNode {
        switch (rota) {
            case "inicio":
                return <Inicio />;
            case "mapa":
                return (
                    <Suspense fallback={<div className="girando" />}>
                        <Mapa visivel={visivel} />
                    </Suspense>
                );
            case "historico":
                return (
                    <Suspense fallback={<div className="girando" />}>
                        <Historico visivel={visivel} />
                    </Suspense>
                );
            case "alertas":
                return (
                    <Suspense fallback={<div className="girando" />}>
                        <Alertas visivel={visivel} />
                    </Suspense>
                );
            case "relatorios":
                return (
                    <Suspense fallback={<div className="girando" />}>
                        <Relatorios visivel={visivel} />
                    </Suspense>
                );
            case "comandos":
                return <Comandos usuario={usuario} visivel={visivel} />;
            case "configuracoes":
                return <Configuracoes usuario={usuario} />;
            case "perfil":
                return <Perfil usuario={usuario} />;
            case "info":
                return <Info usuario={usuario} />;
            case "usuarios":
                return admin ? <Usuarios usuario={usuario} visivel={visivel} /> : null;
            case "servidor":
                return admin ? <Servidor visivel={visivel} /> : null;
            default: {
                const definicao = telasDo(usuario).find((t) => t.rota === rota);

                return definicao ? <EmBreve tela={definicao} /> : null;
            }
        }
    }

    return (
        <>
            <Moldura usuario={usuario} tela={tela}>
                {falha ? (
                    <div className="tela">
                        <p className="aviso erro">Não consegui carregar o painel: {falha}</p>
                    </div>
                ) : (
                    pronto &&
                    [...abertas].map((rota) => (
                        <section
                            key={rota}
                            className={`tela ${rota === "mapa" ? "tela-mapa" : ""} ${rota === tela.rota ? "" : "oculto"}`}
                        >
                            {conteudo(rota, rota === tela.rota)}
                        </section>
                    ))
                )}
            </Moldura>
            <CamadaDeAvisos />
        </>
    );
}
