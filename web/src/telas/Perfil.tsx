// web/src/telas/Perfil.tsx
//
// Tela Perfil (pelo menu do usuário, no canto de cima): foto, nome de
// exibição e senha de quem está logado.
//   - foto: escolhida no computador, recortada em quadrado e reduzida no
//     navegador (ver perfil.ts); PUT/DELETE /auth/perfil/foto;
//   - nome: o que aparece no painel (PUT /auth/perfil). O usuário de
//     login não muda;
//   - senha: POST /auth/trocar-senha (pede a atual). O servidor derruba
//     as outras sessões e devolve um token novo.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { pedir } from "../api";
import { Avatar } from "../componentes/Avatar";
import { avisar, confirmar } from "../componentes/ui";
import { Icone } from "../icones";
import { nomeDeExibicao, removerFoto, salvarFoto, salvarNome, usePerfil } from "../perfil";
import { sair, trocarToken, type Usuario } from "../sessao";

import "../estilos/perfil.css";

// Mesmos limites do servidor (auth/userStore.js).
const SENHA_MIN = 8;
const NOME_MAX = 60;

/** "31/10 às 22:15" */
function dataHora(iso: string | null) {
    const data = iso ? new Date(iso) : null;

    if (!data || Number.isNaN(data.getTime())) return "—";

    return `${data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
}

// ------------------------------------------------------------------
// FOTO E NOME
// ------------------------------------------------------------------

function FotoENome({ usuario }: { usuario: Usuario }) {
    const perfil = usePerfil();
    const arquivo = useRef<HTMLInputElement>(null);
    const [enviandoFoto, setEnviandoFoto] = useState(false);
    const [nome, setNome] = useState("");
    const [salvandoNome, setSalvandoNome] = useState(false);
    const [erroNome, setErroNome] = useState<string | null>(null);

    // O nome do servidor chega depois de a tela abrir.
    useEffect(() => {
        if (perfil) setNome(perfil.nome);
    }, [perfil?.nome]);

    const exibido = nomeDeExibicao(perfil, usuario);
    const nomeMudou = perfil !== null && nome.trim() !== perfil.nome;

    async function escolherFoto(lista: FileList | null) {
        const escolhido = lista?.[0];

        if (arquivo.current) arquivo.current.value = "";
        if (!escolhido) return;

        setEnviandoFoto(true);

        try {
            await salvarFoto(escolhido);
            avisar("Foto do perfil atualizada.", { tom: "ok" });
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Foto" });
        } finally {
            setEnviandoFoto(false);
        }
    }

    async function tirarFoto() {
        if (!(await confirmar({ titulo: "Remover foto", mensagem: "Tirar a foto do perfil? No lugar dela aparecem as iniciais do nome.", confirmar: "Remover", perigo: true }))) return;

        setEnviandoFoto(true);

        try {
            await removerFoto();
        } catch (falha) {
            avisar((falha as Error).message, { tom: "erro", titulo: "Foto" });
        } finally {
            setEnviandoFoto(false);
        }
    }

    async function gravarNome(evento: FormEvent) {
        evento.preventDefault();

        if (nome.trim().length > NOME_MAX) return setErroNome(`O nome deve ter no máximo ${NOME_MAX} caracteres.`);

        setSalvandoNome(true);
        setErroNome(null);

        try {
            await salvarNome(nome);
            avisar("Nome salvo.", { tom: "ok" });
        } catch (falha) {
            setErroNome((falha as Error).message);
        } finally {
            setSalvandoNome(false);
        }
    }

    return (
        <section className="cartao perfil-bloco">
            <h2>Foto e nome</h2>

            <div className="perfil-foto">
                <Avatar nome={exibido} foto={perfil?.foto} tamanho={112} />
                <div className="perfil-foto-acoes">
                    <b>{exibido}</b>
                    <span className="muted pequeno">{usuario.usuario} · {usuario.perfil === "admin" ? "Administrador" : "Usuário"}</span>
                    <div className="perfil-foto-botoes">
                        <button className="botao secundario compacto" type="button" disabled={enviandoFoto || !perfil} onClick={() => arquivo.current?.click()}>
                            {enviandoFoto ? <span className="girando pequeno" /> : <Icone nome="camera" classe="pequeno" />} {perfil?.foto ? "Trocar foto" : "Escolher foto"}
                        </button>
                        {perfil?.foto && (
                            <button className="botao secundario compacto" type="button" disabled={enviandoFoto} onClick={() => void tirarFoto()}>
                                <Icone nome="apagar" classe="pequeno" /> Remover
                            </button>
                        )}
                    </div>
                    <small className="muted">JPG, PNG ou WebP. A imagem é recortada em quadrado e reduzida antes de enviar.</small>
                    <input ref={arquivo} className="oculto" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => void escolherFoto(e.target.files)} />
                </div>
            </div>

            <form className="perfil-nome" onSubmit={gravarNome}>
                <label className="campo">
                    <span>Nome</span>
                    <input maxLength={NOME_MAX} placeholder={usuario.usuario} value={nome} disabled={!perfil} onChange={(e) => setNome(e.target.value)} />
                    <small>O nome que aparece no painel. Em branco, aparece o usuário de login.</small>
                </label>
                <label className="campo">
                    <span>Usuário de login</span>
                    <input value={usuario.usuario} readOnly disabled />
                    <small>Usado para entrar; não muda.</small>
                </label>
                {erroNome && <p className="aviso erro">{erroNome}</p>}
                <div className="perfil-acoes">
                    <button className="botao" type="submit" disabled={salvandoNome || !nomeMudou}>
                        {salvandoNome ? <span className="girando pequeno" /> : <Icone nome="ok" classe="pequeno" />} Salvar nome
                    </button>
                </div>
            </form>
        </section>
    );
}

// ------------------------------------------------------------------
// SENHA
// ------------------------------------------------------------------

function Senha({ usuario }: { usuario: Usuario }) {
    const [expiraEm, setExpiraEm] = useState<string | null>(null);
    const [atual, setAtual] = useState("");
    const [nova, setNova] = useState("");
    const [repetida, setRepetida] = useState("");
    const [erro, setErro] = useState<string | null>(null);
    const [salvando, setSalvando] = useState(false);

    function lerSessao() {
        pedir<{ expiraEm: string }>("GET", "/auth/me")
            .then((r) => setExpiraEm(r.expiraEm))
            .catch(() => setExpiraEm(null));
    }

    useEffect(lerSessao, []);

    async function trocar(evento: FormEvent) {
        evento.preventDefault();

        if (!atual) return setErro("Digite a senha atual.");
        if (nova.length < SENHA_MIN) return setErro(`A senha nova deve ter pelo menos ${SENHA_MIN} caracteres.`);
        if (nova.toLowerCase() === usuario.usuario.toLowerCase()) return setErro("A senha não pode ser igual ao usuário.");
        if (nova === atual) return setErro("A senha nova deve ser diferente da atual.");
        if (nova !== repetida) return setErro("A confirmação não confere com a senha nova.");

        setSalvando(true);
        setErro(null);

        try {
            // 401 aqui é senha atual errada, não sessão vencida.
            const resposta = await pedir<{ token: string }>(
                "POST",
                "/auth/trocar-senha",
                { usuario: usuario.usuario, senhaAtual: atual, senhaNova: nova },
                { sairSe401: false }
            );

            trocarToken(resposta.token);
            setAtual("");
            setNova("");
            setRepetida("");
            lerSessao();
            avisar("Senha trocada. As outras sessões abertas com a senha antiga foram encerradas.", { tom: "ok", titulo: "Perfil" });
        } catch (falha) {
            setErro((falha as Error).message);
        } finally {
            setSalvando(false);
        }
    }

    return (
        <section className="cartao perfil-bloco">
            <h2>Senha</h2>
            <p className="muted pequeno">Vale para o login deste painel. As outras sessões abertas com a senha antiga são encerradas.</p>

            <form onSubmit={trocar}>
                {/* Usuário oculto: o gerenciador de senhas do navegador sabe de qual conta é a senha. */}
                <input type="text" className="oculto" autoComplete="username" value={usuario.usuario} readOnly tabIndex={-1} aria-hidden="true" />
                <label className="campo">
                    <span>Senha atual</span>
                    <input type="password" autoComplete="current-password" value={atual} onChange={(e) => setAtual(e.target.value)} />
                </label>
                <div className="perfil-duas">
                    <label className="campo">
                        <span>Senha nova</span>
                        <input type="password" autoComplete="new-password" value={nova} onChange={(e) => setNova(e.target.value)} />
                        <small>Pelo menos {SENHA_MIN} caracteres.</small>
                    </label>
                    <label className="campo">
                        <span>Repita a senha nova</span>
                        <input type="password" autoComplete="new-password" value={repetida} onChange={(e) => setRepetida(e.target.value)} />
                    </label>
                </div>
                {erro && <p className="aviso erro">{erro}</p>}
                <div className="perfil-acoes">
                    <button className="botao" type="submit" disabled={salvando || !atual || !nova}>
                        {salvando ? <span className="girando pequeno" /> : <Icone nome="cadeado" classe="pequeno" />} Trocar senha
                    </button>
                </div>
            </form>

            <div className="perfil-sessao">
                <div className="detalhes-linha"><span className="muted">Sessão termina em</span><b>{dataHora(expiraEm)}</b></div>
                <button className="botao secundario compacto" type="button" onClick={sair}>
                    <Icone nome="sair" classe="pequeno" /> Sair do painel
                </button>
            </div>
        </section>
    );
}

// ------------------------------------------------------------------
// TELA
// ------------------------------------------------------------------

export function Perfil({ usuario }: { usuario: Usuario }) {
    return (
        <>
            <div className="tela-cabecalho">
                <div>
                    <h1>Perfil</h1>
                    <p className="muted">A sua foto, o nome que aparece no painel e a senha de acesso.</p>
                </div>
            </div>

            <div className="perfil-grade">
                <FotoENome usuario={usuario} />
                <Senha usuario={usuario} />
            </div>
        </>
    );
}
