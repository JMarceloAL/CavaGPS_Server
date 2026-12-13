// web/src/sessao.ts
//
// Sessão do painel web. O token fica na sessionStorage (gravado pelo
// login.html); o guarda do <head> (estatico/painel-guarda.js) já mandou
// para o login quem chegou sem token. Aqui: confirmar a sessão com o
// servidor antes de desenhar o painel, mantê-la viva enquanto a aba é
// usada e sair.

const CHAVE = "cc_token";

// Parada a aba, o servidor expira a sessão sozinho por inatividade.
const PING_MS = 5 * 60 * 1000;

export interface Usuario {
    usuario: string;
    perfil: "admin" | "usuario";
}

export function token(): string {
    try {
        return sessionStorage.getItem(CHAVE) || "";
    } catch {
        return "";
    }
}

/**
 * Troca o token guardado (ex.: depois de trocar a senha, o servidor
 * derruba as sessões antigas e abre uma nova).
 */
export function trocarToken(novo: string): void {
    try {
        sessionStorage.setItem(CHAVE, novo);
    } catch {
        /* ignora */
    }
}

export function cabecalho(): Record<string, string> {
    return { Authorization: `Bearer ${token()}` };
}

export function sair(): void {
    try {
        // sendBeacon leva o cookie de portaria junto e sobrevive à
        // navegação: o servidor derruba a sessão mesmo que a página
        // feche no instante seguinte.
        navigator.sendBeacon("/auth/logout");
    } catch {
        /* ignora */
    }

    try {
        sessionStorage.clear();
    } catch {
        /* ignora */
    }

    location.replace("/login.html");
}

/**
 * Confirma a sessão com o servidor. Sessão inválida vai para o login e
 * a promessa nunca resolve (a página está saindo).
 */
export function confirmarSessao(): Promise<Usuario> {
    if (!token()) {
        sair();
        return new Promise(() => {});
    }

    return fetch("/auth/me", {
        credentials: "same-origin",
        cache: "no-store",
        headers: cabecalho(),
    })
        .then((resposta) => {
            if (!resposta.ok) {
                throw new Error("sessao");
            }

            return resposta.json() as Promise<Usuario>;
        })
        .catch(() => {
            sair();
            return new Promise<Usuario>(() => {});
        });
}

/** Mantém a sessão viva enquanto a aba está sendo usada. */
export function manterSessao(): void {
    setInterval(() => {
        if (document.hidden || !token()) {
            return;
        }

        fetch("/auth/ping", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            headers: cabecalho(),
        })
            .then((resposta) => {
                if (resposta.status === 401) {
                    sair();
                }
            })
            .catch(() => {
                /* rede caiu: tenta de novo no próximo ciclo */
            });
    }, PING_MS);
}
