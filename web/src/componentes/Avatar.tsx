// web/src/componentes/Avatar.tsx
//
// Foto do usuário (ou as iniciais do nome, sobre a cor primária), na
// barra do topo, no menu do usuário e na tela Perfil.

import { iniciais } from "../perfil";

export function Avatar({ nome, foto, tamanho = 32 }: { nome: string; foto: string | null | undefined; tamanho?: number }) {
    const medida = { width: tamanho, height: tamanho, fontSize: Math.round(tamanho * 0.38) };

    return foto ? (
        <img className="usuario-avatar foto" src={foto} alt="" style={medida} />
    ) : (
        <span className="usuario-avatar" style={medida} aria-hidden="true">{iniciais(nome)}</span>
    );
}
