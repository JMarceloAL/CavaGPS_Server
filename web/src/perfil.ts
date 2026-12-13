// web/src/perfil.ts
//
// Perfil do usuário logado (GET/PUT /auth/perfil): nome de exibição e
// foto. Compartilhado entre a barra do topo (menu do usuário) e a tela
// Perfil. O usuário de login não muda; o nome é só o que aparece.
//
// A foto é reduzida aqui no navegador (quadrado de 256 px, JPEG) antes
// de ir para o servidor, que aceita até 150 KB.
//
// Também traz as permissões da conta (definidas pelo admin na tela
// Usuários): o painel esconde o que ela não pode; o servidor recusa de
// qualquer jeito (api/escopoUsuario.js).

import { useSyncExternalStore } from "react";
import { pedir } from "./api";
import type { Usuario } from "./sessao";

export type NivelComando = "nenhum" | "consultas" | "completo";

export interface Permissoes {
    /** Adicionar, renomear e remover da própria lista (e o QR). */
    rastreadores: boolean;
    comandos: NivelComando;
    /** Mudar alertas e cercas (ver sempre pode). */
    alertas: boolean;
    historico: boolean;
    relatorios: boolean;
}

/** Admin, ou servidor sem a gestão de usuários: pode tudo. */
export const PERMISSOES_COMPLETAS: Permissoes = { rastreadores: true, comandos: "completo", alertas: true, historico: true, relatorios: true };

export interface PerfilUsuario extends Usuario {
    nome: string;
    /** data URL da imagem, ou null. */
    foto: string | null;
    permissoes?: Permissoes;
}

const LADO_FOTO = 256;
const QUALIDADE_FOTO = 0.85;

// Arquivo escolhido maior que isso nem é aberto.
const ARQUIVO_MAX_BYTES = 15 * 1024 * 1024;

let atual: PerfilUsuario | null = null;

const inscritos = new Set<() => void>();

function mudar(novo: PerfilUsuario) {
    atual = novo;
    inscritos.forEach((funcao) => funcao());
}

/** Perfil carregado (null até chegar); redesenha quando muda. */
export function usePerfil(): PerfilUsuario | null {
    return useSyncExternalStore(
        (funcao) => {
            inscritos.add(funcao);

            return () => {
                inscritos.delete(funcao);
            };
        },
        () => atual
    );
}

/** O que a conta logada pode fazer; redesenha quando muda. */
export function usePermissoes(): Permissoes {
    return usePerfil()?.permissoes ?? PERMISSOES_COMPLETAS;
}

export async function carregarPerfil() {
    mudar(await pedir<PerfilUsuario>("GET", "/auth/perfil"));
}

export async function salvarNome(nome: string) {
    mudar(await pedir<PerfilUsuario>("PUT", "/auth/perfil", { nome }));
}

export async function removerFoto() {
    mudar(await pedir<PerfilUsuario>("DELETE", "/auth/perfil/foto"));
}

/** Reduz a imagem escolhida e grava como foto do perfil. */
export async function salvarFoto(arquivo: File) {
    if (!arquivo.type.startsWith("image/")) {
        throw new Error("Escolha um arquivo de imagem (JPG, PNG...).");
    }

    if (arquivo.size > ARQUIVO_MAX_BYTES) {
        throw new Error("Imagem grande demais. Escolha uma de até 15 MB.");
    }

    mudar(await pedir<PerfilUsuario>("PUT", "/auth/perfil/foto", await reduzir(arquivo)));
}

/** Recorta o centro em quadrado e reduz para LADO_FOTO px, em JPEG. */
async function reduzir(arquivo: File): Promise<Blob> {
    let imagem: ImageBitmap;

    try {
        imagem = await createImageBitmap(arquivo);
    } catch {
        throw new Error("Não consegui abrir esta imagem. Tente outra (JPG ou PNG).");
    }

    const lado = Math.min(imagem.width, imagem.height);
    const tela = document.createElement("canvas");

    tela.width = LADO_FOTO;
    tela.height = LADO_FOTO;

    const contexto = tela.getContext("2d");

    if (!contexto) {
        throw new Error("O navegador não conseguiu preparar a foto.");
    }

    // Fundo branco: PNG transparente não vira preto no JPEG.
    contexto.fillStyle = "#FFFFFF";
    contexto.fillRect(0, 0, LADO_FOTO, LADO_FOTO);
    contexto.drawImage(imagem, (imagem.width - lado) / 2, (imagem.height - lado) / 2, lado, lado, 0, 0, LADO_FOTO, LADO_FOTO);
    imagem.close();

    return new Promise((resolve, reject) => {
        tela.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error("O navegador não conseguiu preparar a foto."))),
            "image/jpeg",
            QUALIDADE_FOTO
        );
    });
}

/** O nome que aparece: o de exibição, ou o usuário de login. */
export function nomeDeExibicao(perfil: PerfilUsuario | null, usuario: Usuario): string {
    return perfil?.nome || usuario.usuario;
}

/** "João Marcelo" -> "JM"; "marcelo" -> "MA" */
export function iniciais(nome: string): string {
    const palavras = nome.trim().split(/\s+/).filter(Boolean);

    if (palavras.length >= 2) {
        return (palavras[0][0] + palavras[palavras.length - 1][0]).toUpperCase();
    }

    return (palavras[0] || "?").replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase() || "?";
}
