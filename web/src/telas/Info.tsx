// web/src/telas/Info.tsx

import { useEstado } from "../estado";
import type { Usuario } from "../sessao";

export function Info({ usuario }: { usuario: Usuario }) {
    const { config } = useEstado();

    return (
        <>
            <div className="tela-cabecalho"><div><h1>Info</h1></div></div>
            <div className="cartao info-cartao">
                <h3 className="marca"><span className="cava">CAVA</span> Tracker · Web</h3>
                <p className="muted">Versão para navegador do aplicativo CAVA-Tracker-j16, servida pelo próprio servidor de rastreamento. Os comandos por SMS ficam só no aplicativo do celular.</p>
                <div className="detalhes">
                    <div className="detalhes-linha"><span className="muted">Usuário</span><b>{usuario.usuario}</b></div>
                    <div className="detalhes-linha"><span className="muted">Perfil</span><b>{usuario.perfil === "admin" ? "Administrador" : "Usuário"}</b></div>
                    <div className="detalhes-linha"><span className="muted">Servidor</span><b>{location.host}</b></div>
                    <div className="detalhes-linha"><span className="muted">Mapa</span><b>{config?.mapTilerKey ? "MapTiler" : "OpenStreetMap (sem MAPTILER_KEY)"}</b></div>
                </div>
            </div>
        </>
    );
}
