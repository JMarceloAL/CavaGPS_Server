// web/vite.config.ts
//
// Build do painel web. O código-fonte fica em web/ e o resultado vai
// para ../public com os MESMOS nomes de antes (app.html, adicionar.html),
// então as rotas, o porteiro de sessão e as CSPs do servidor
// (api/apiServer.js, auth/security.js) não mudam. Os JS/CSS gerados
// ficam em public/assets/ (apagada e refeita a cada build); o login.html
// continua em public/ e não é tocado.
//
// `npm run dev` abre o painel pelo Vite (http://localhost:5173/app.html)
// e repassa a API para um Gps-Server local (GPS_SERVER, padrão
// http://localhost:3999).

import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const PUBLICO = fileURLToPath(new URL("../public", import.meta.url));
const SERVIDOR = process.env.GPS_SERVER || "http://localhost:3999";

/** Apaga public/assets antes do build (os nomes têm hash e acumulariam). */
function limparAssets(): Plugin {
    return {
        name: "limpar-assets",
        apply: "build",
        buildStart() {
            rmSync(`${PUBLICO}/assets`, { recursive: true, force: true });
        },
    };
}

export default defineConfig({
    plugins: [react(), limparAssets()],

    // Arquivos copiados como estão para public/ (o guarda do <head>).
    publicDir: "estatico",

    build: {
        outDir: PUBLICO,
        emptyOutDir: false,
        assetsDir: "assets",
        chunkSizeWarningLimit: 1500,
        rolldownOptions: {
            input: {
                app: fileURLToPath(new URL("app.html", import.meta.url)),
                adicionar: fileURLToPath(new URL("adicionar.html", import.meta.url)),
            },
        },
    },

    server: {
        proxy: Object.fromEntries(
            ["/api", "/web/api", "/web/qr", "/auth", "/admin/api", "/login.html", "/login", "/health"]
                .map((rota) => [rota, { target: SERVIDOR }])
                .concat([["/ws", { target: SERVIDOR, ws: true }]])
        ),
    },
});
