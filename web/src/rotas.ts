// web/src/rotas.ts
//
// Telas do painel, na ordem do Drawer do app, e a rota atual (#/inicio,
// #/mapa...). Rotas por hash: os endereços antigos (/admin.html ->
// /app.html#/servidor) continuam funcionando e o servidor não precisa
// conhecer as rotas.

import { useSyncExternalStore } from "react";
import type { NomeIcone } from "./icones";
import { PERMISSOES_COMPLETAS, usePermissoes, type Permissoes } from "./perfil";
import type { Usuario } from "./sessao";

export interface Tela {
    rota: string;
    titulo: string;
    icone: NomeIcone;
    secao: string;
    /** Aparece nas abas de baixo (celular), como o TabNavigator do app. */
    abas?: boolean;
    /** false: fora do menu lateral (abre por outro caminho, ex.: Perfil). */
    menu?: boolean;
    /** Só aparece (e só abre) se a conta tiver a permissão (tela Usuários). */
    permite?: (p: Permissoes) => boolean;
}

export const TELAS: Tela[] = [
    { rota: "inicio", titulo: "Início", icone: "inicio", abas: true, secao: "Rastreamento" },
    { rota: "mapa", titulo: "Mapa", icone: "mapa", abas: true, secao: "Rastreamento" },
    { rota: "comandos", titulo: "Comandos", icone: "comandos", abas: true, secao: "Rastreamento", permite: (p) => p.comandos !== "nenhum" },
    { rota: "historico", titulo: "Histórico", icone: "historico", abas: true, secao: "Rastreamento", permite: (p) => p.historico },
    { rota: "alertas", titulo: "Alertas e cercas", icone: "alertas", secao: "Gestão" },
    { rota: "relatorios", titulo: "Relatórios", icone: "relatorios", secao: "Gestão", permite: (p) => p.relatorios },
    { rota: "configuracoes", titulo: "Configurações", icone: "configuracoes", secao: "Sistema" },
    { rota: "info", titulo: "Info", icone: "info", secao: "Sistema" },
    // Pelo menu do usuário, no canto de cima.
    { rota: "perfil", titulo: "Perfil", icone: "usuario", secao: "Conta", menu: false },
];

// Só perfil admin.
export const TELAS_ADMIN: Tela[] = [
    { rota: "usuarios", titulo: "Usuários", icone: "usuarios", secao: "Administração" },
    { rota: "servidor", titulo: "Servidor", icone: "monitor", secao: "Administração" },
];

/** Telas que a conta pode abrir (admin: todas, mais as de administração). */
export function telasDo(usuario: Usuario, permissoes: Permissoes = PERMISSOES_COMPLETAS): Tela[] {
    if (usuario.perfil === "admin") return [...TELAS, ...TELAS_ADMIN];

    return TELAS.filter((t) => !t.permite || t.permite(permissoes));
}

function lerHash() {
    return location.hash.replace(/^#\/?/, "");
}

function inscrever(funcao: () => void) {
    window.addEventListener("hashchange", funcao);

    return () => window.removeEventListener("hashchange", funcao);
}

/** Rota atual (as desconhecidas viram "inicio"). */
export function useRota(usuario: Usuario): Tela {
    const rota = useSyncExternalStore(inscrever, lerHash);
    const telas = telasDo(usuario, usePermissoes());

    return telas.find((t) => t.rota === rota) || telas[0];
}

export function irPara(rota: string) {
    location.hash = `#/${rota}`;
}
