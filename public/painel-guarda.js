// public/painel-guarda.js (gerado de web/estatico/painel-guarda.js)
//
// Roda no <head> do painel, antes de qualquer coisa aparecer: não deixa
// a página ser aberta dentro de um iframe, aplica o tema salvo (para não
// piscar o tema claro) e, sem token de sessão, vai direto para o login.
// A confirmação da sessão com o servidor (/auth/me) é feita pelo React
// (web/src/sessao.ts). Arquivo separado porque a CSP não aceita script
// embutido.

(function () {
    "use strict";

    if (window.top !== window.self) {
        document.documentElement.innerHTML = "";
        window.top.location = window.self.location;
        return;
    }

    try {
        var tema = localStorage.getItem("cc_tema");

        if (tema) {
            document.documentElement.setAttribute("data-tema", tema);
        }
    } catch (e) {
        /* sem localStorage: fica o tema padrão */
    }

    var token = "";

    try {
        token = sessionStorage.getItem("cc_token") || "";
    } catch (e) {
        /* ignora */
    }

    if (!token) {
        location.replace("/login.html");
    }
})();
