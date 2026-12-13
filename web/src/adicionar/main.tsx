// web/src/adicionar/main.tsx
//
// Página /adicionar?t=<token> (celular que leu o QR do painel web).
// Confere o token em GET /web/qr/:token e cadastra com
// POST /web/qr/:token { nome, imei }. Sem login: o token vale um
// cadastro só, por 10 minutos (ver auth/qrTokenStore.js). A CSP desta
// página (CSP_ADICIONAR) não aceita estilo embutido: nada de style={}.

import { createRoot } from "react-dom/client";
import { Adicionar } from "./Adicionar";

import "../estilos/tema.css";
import "../estilos/adicionar.css";

// Segue o tema claro/escuro do celular.
if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    document.documentElement.setAttribute("data-tema", "dark");
}

createRoot(document.getElementById("raiz")!).render(<Adicionar />);
