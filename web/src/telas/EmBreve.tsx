// web/src/telas/EmBreve.tsx
//
// Telas do app que ainda não chegaram ao painel web: mostra o que vem
// nas próximas fases (rotas em web/src/rotas.ts). Hoje todas as telas do
// app já estão no painel; fica para as próximas.

import { Icone } from "../icones";
import type { Tela } from "../rotas";

// rota -> o que a tela vai ter.
const PREVISTO: Record<string, string[]> = {};

export function EmBreve({ tela }: { tela: Tela }) {
    return (
        <>
            <div className="tela-cabecalho"><div><h1>{tela.titulo}</h1></div></div>
            <div className="cartao em-breve">
                <div className="avatar grande"><Icone nome={tela.icone} /></div>
                <h3>Em breve na versão web</h3>
                <p className="muted">Esta tela está no aplicativo e vem nas próximas fases do painel. Vai ter:</p>
                <ul>
                    {(PREVISTO[tela.rota] || []).map((item) => <li key={item}>{item}</li>)}
                </ul>
            </div>
        </>
    );
}
