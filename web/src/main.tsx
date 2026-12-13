// web/src/main.tsx
//
// Entrada do painel web (app.html). Confirma a sessão com o servidor
// antes de desenhar qualquer coisa; sem sessão, sessao.ts leva para o
// login e o painel nem aparece.

import { createRoot } from "react-dom/client";
import { App } from "./App";
import { confirmarSessao, manterSessao } from "./sessao";

import "./estilos/tema.css";
import "./estilos/app.css";
import "./estilos/servidor.css";

confirmarSessao().then((usuario) => {
    manterSessao();
    createRoot(document.getElementById("raiz")!).render(<App usuario={usuario} />);
});
