// web/src/tema.ts
//
// Tema do painel (APP_THEMES do app; as cores ficam em estilos/tema.css).
// O tema é o atributo data-tema do <html>, salvo em localStorage
// ("cc_tema") e aplicado antes da página aparecer por
// estatico/painel-guarda.js. Escolhido na tela Configurações; trocar
// avisa com o evento "cc-tema" (os mapas trocam o estilo).

import { useSyncExternalStore } from "react";

export const TEMAS = [
    { valor: "light", rotulo: "Padrão", escuro: false },
    { valor: "dark", rotulo: "Escuro", escuro: true },
    { valor: "pastel", rotulo: "Pastel", escuro: false },
    { valor: "cyberpunk", rotulo: "Cyberpunk", escuro: true },
    { valor: "retrowave", rotulo: "Desert", escuro: false },
];

export function temaAtual(): string {
    return document.documentElement.dataset.tema || "light";
}

export function trocarTema(tema: string) {
    document.documentElement.setAttribute("data-tema", tema);

    try {
        localStorage.setItem("cc_tema", tema);
    } catch {
        /* ignora */
    }

    window.dispatchEvent(new Event("cc-tema"));
}

/** Tema atual; redesenha quando ele muda. */
export function useTema(): string {
    return useSyncExternalStore((funcao) => {
        window.addEventListener("cc-tema", funcao);

        return () => window.removeEventListener("cc-tema", funcao);
    }, temaAtual);
}
