// web/src/telas/ServidorConfig.tsx
//
// Aba Configuração da tela Servidor (só admin): o que fica no .env do
// servidor (data/envConfig.js, rotas /admin/api/config).
//   - Chave da API: a que o aplicativo usa. Vale na hora (o app para de
//     conectar até receber a nova). "Mostrar" pede a senha.
//   - Chave do MapTiler: estilo do mapa (sem ela, OpenStreetMap). Vale na
//     hora; o painel aberto troca o mapa ao recarregar.
//   - Portas TCP (rastreadores) e HTTP (painel, API e WebSocket): ficam
//     salvas e só abrem depois de reiniciar o servidor.
// Toda mudança pede a senha do admin de novo.

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { pedir } from "../api";
import { avisar, confirmar, Modal } from "../componentes/ui";
import { Icone } from "../icones";

interface Resumo {
    apiKey: { definida: boolean; final: string };
    mapTilerKey: { definida: boolean; final: string };
    portas: { tcp: { emUso: number; salva: number }; http: { emUso: number; salva: number } };
    reiniciarParaAplicar: boolean;
}

interface Mudancas {
    apiKey?: string;
    mapTilerKey?: string;
    tcpPort?: number;
    httpPort?: number;
}

// Mesmos limites do servidor (data/envConfig.js).
const API_KEY_MIN = 16;
const API_KEY_MAX = 128;

/** Pedido que exige a senha; ainda sem ela, o modal pede. */
export interface PedidoDeSenha {
    titulo: string;
    texto: ReactNode;
    acao: (senha: string) => Promise<void>;
}

/** 40 caracteres aleatórios (letras, números, - e _). */
function gerarChave() {
    const bytes = crypto.getRandomValues(new Uint8Array(30));

    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Copia; fora de HTTPS o navegador não deixa usar a área de transferência direto. */
async function copiar(texto: string) {
    try {
        await navigator.clipboard.writeText(texto);
    } catch {
        const campo = document.createElement("textarea");

        campo.value = texto;
        document.body.appendChild(campo);
        campo.select();
        document.execCommand("copy");
        campo.remove();
    }

    avisar("Copiado.", { tom: "ok", duracaoMs: 2000 });
}

export function ModalSenha({ pedido, aoFechar }: { pedido: PedidoDeSenha; aoFechar: () => void }) {
    const [senha, setSenha] = useState("");
    const [erro, setErro] = useState<string | null>(null);
    const [enviando, setEnviando] = useState(false);

    async function enviar(evento: FormEvent) {
        evento.preventDefault();

        if (!senha) return setErro("Digite a sua senha.");

        setEnviando(true);
        setErro(null);

        try {
            await pedido.acao(senha);
            aoFechar();
        } catch (falha) {
            setErro((falha as Error).message);
            setEnviando(false);
        }
    }

    return (
        <Modal titulo={pedido.titulo} largura={440} aoFechar={aoFechar}>
            <form onSubmit={enviar}>
                <div className="muted cfg-modal-texto">{pedido.texto}</div>
                <label className="campo">
                    <span>Sua senha de administrador</span>
                    <input type="password" autoComplete="current-password" value={senha} onChange={(e) => setSenha(e.target.value)} />
                </label>
                {erro && <p className="aviso erro">{erro}</p>}
                <div className="modal-acoes">
                    <button className="botao secundario" type="button" onClick={aoFechar}>Cancelar</button>
                    <button className="botao" type="submit" disabled={enviando}>
                        {enviando && <span className="girando pequeno" />} Confirmar
                    </button>
                </div>
            </form>
        </Modal>
    );
}

export function ConfigDoServidor({ visivel }: { visivel: boolean }) {
    const [resumo, setResumo] = useState<Resumo | null>(null);
    const [erro, setErro] = useState<string | null>(null);
    const [pedidoSenha, setPedidoSenha] = useState<PedidoDeSenha | null>(null);

    const [novaApiKey, setNovaApiKey] = useState("");
    const [apiKeyVisivel, setApiKeyVisivel] = useState<string | null>(null);
    const [novaMapTiler, setNovaMapTiler] = useState("");
    const [tcp, setTcp] = useState("");
    const [http, setHttp] = useState("");

    function preencherPortas(r: Resumo) {
        setTcp(String(r.portas.tcp.salva));
        setHttp(String(r.portas.http.salva));
    }

    // Carrega na primeira vez que a aba aparece.
    useEffect(() => {
        if (!visivel || resumo) return;

        pedir<Resumo>("GET", "/admin/api/config")
            .then((r) => {
                setResumo(r);
                preencherPortas(r);
                setErro(null);
            })
            .catch((falha: Error) => setErro(falha.message));
    }, [visivel]);

    /** Grava com a senha (401 aqui é senha errada, não sessão vencida). */
    async function gravar(senha: string, mudancas: Mudancas) {
        const r = await pedir<Resumo>("PUT", "/admin/api/config", { senha, ...mudancas }, { sairSe401: false });

        setResumo(r);
        preencherPortas(r);

        return r;
    }

    // --------------------------------------------------------------
    // CHAVE DA API
    // --------------------------------------------------------------

    function mostrarApiKey() {
        setPedidoSenha({
            titulo: "Mostrar a chave da API",
            texto: "A chave aparece só nesta tela, para você configurar o aplicativo. Não compartilhe.",
            acao: async (senha) => {
                const r = await pedir<{ apiKey: string }>("POST", "/admin/api/config/revelar", { senha }, { sairSe401: false });

                setApiKeyVisivel(r.apiKey);
            },
        });
    }

    async function trocarApiKey(evento: FormEvent) {
        evento.preventDefault();

        const chave = novaApiKey.trim();

        if (chave.length < API_KEY_MIN || chave.length > API_KEY_MAX) {
            return avisar(`A chave deve ter de ${API_KEY_MIN} a ${API_KEY_MAX} caracteres.`, { tom: "erro", titulo: "Chave da API" });
        }

        if (!/^[A-Za-z0-9._~-]+$/.test(chave)) {
            return avisar("Use só letras, números e . _ ~ - (sem espaço).", { tom: "erro", titulo: "Chave da API" });
        }

        const sim = await confirmar({
            titulo: "Trocar a chave da API",
            mensagem: "A chave antiga para de funcionar na hora: o aplicativo de todos os celulares fica sem conexão com o servidor até receber a chave nova (Configurações > API do servidor). Continuar?",
            confirmar: "Trocar a chave",
            perigo: true,
        });

        if (!sim) return;

        setPedidoSenha({
            titulo: "Trocar a chave da API",
            texto: "Confirme com a sua senha para gravar a chave nova.",
            acao: async (senha) => {
                await gravar(senha, { apiKey: chave });
                setApiKeyVisivel(chave);
                setNovaApiKey("");
                avisar("Chave da API trocada. Coloque a chave nova no aplicativo.", { tom: "ok", titulo: "Chave da API", duracaoMs: 8000 });
            },
        });
    }

    // --------------------------------------------------------------
    // MAPTILER
    // --------------------------------------------------------------

    function salvarMapTiler(chave: string) {
        setPedidoSenha({
            titulo: chave ? "Chave do MapTiler" : "Remover a chave do MapTiler",
            texto: chave
                ? "Confirme com a sua senha para gravar a chave do mapa."
                : "Sem a chave, o mapa usa o OpenStreetMap. Confirme com a sua senha.",
            acao: async (senha) => {
                await gravar(senha, { mapTilerKey: chave });
                setNovaMapTiler("");
                avisar("Mapa atualizado no servidor. Recarregue o painel para ver o novo mapa.", { tom: "ok", titulo: "MapTiler", duracaoMs: 8000 });
            },
        });
    }

    // --------------------------------------------------------------
    // PORTAS
    // --------------------------------------------------------------

    async function salvarPortas(evento: FormEvent) {
        evento.preventDefault();

        if (!resumo) return;

        const portaTcp = Number(tcp);
        const portaHttp = Number(http);

        for (const [nome, porta] of [["TCP", portaTcp], ["HTTP", portaHttp]] as const) {
            if (!Number.isInteger(porta) || porta < 1 || porta > 65535) {
                return avisar(`A porta ${nome} deve ser um número de 1 a 65535.`, { tom: "erro", titulo: "Portas" });
            }
        }

        if (portaTcp === portaHttp) {
            return avisar("A porta TCP e a HTTP precisam ser diferentes.", { tom: "erro", titulo: "Portas" });
        }

        const mudouTcp = portaTcp !== resumo.portas.tcp.salva;
        const mudouHttp = portaHttp !== resumo.portas.http.salva;

        if (!mudouTcp && !mudouHttp) return;

        const avisos = [
            mudouTcp && `Os rastreadores continuam mandando para a porta ${resumo.portas.tcp.emUso}: mude neles também (comando SERVER por SMS, no aplicativo), senão param de chegar ao servidor.`,
            mudouHttp && `O painel e o aplicativo passam a usar a porta ${portaHttp}: o endereço muda (ex.: http://IP:${portaHttp}) e o app precisa da URL nova.`,
            (portaTcp < 1024 || portaHttp < 1024) && "Portas abaixo de 1024 podem exigir permissão de administrador do sistema.",
            "Libere as portas novas no firewall e no roteador, se for o caso.",
        ].filter(Boolean);

        const sim = await confirmar({
            titulo: "Trocar as portas",
            mensagem: `As portas novas só abrem depois de reiniciar o servidor. ${avisos.join(" ")}`,
            confirmar: "Salvar portas",
        });

        if (!sim) return;

        setPedidoSenha({
            titulo: "Trocar as portas",
            texto: "Confirme com a sua senha para gravar as portas no .env.",
            acao: async (senha) => {
                await gravar(senha, { ...(mudouTcp ? { tcpPort: portaTcp } : {}), ...(mudouHttp ? { httpPort: portaHttp } : {}) });
                avisar("Portas salvas. Reinicie o servidor para abrir as portas novas.", { tom: "ok", titulo: "Portas", duracaoMs: 8000 });
            },
        });
    }

    // --------------------------------------------------------------
    // DESENHO
    // --------------------------------------------------------------

    if (erro) {
        return <div className="cartao adm-cartao largo"><p className="aviso erro">Não consegui ler a configuração: {erro}</p></div>;
    }

    if (!resumo) {
        return <div className="cartao adm-cartao largo"><div className="girando" /></div>;
    }

    const { portas } = resumo;

    return (
        <>
            {resumo.reiniciarParaAplicar && (
                <div className="aviso-config adm-cartao largo">
                    <strong>Reinicie o servidor para aplicar as portas</strong>
                    Salvo no .env: TCP {portas.tcp.salva} e HTTP {portas.http.salva}. Em uso agora: TCP {portas.tcp.emUso} e HTTP {portas.http.emUso}.
                </div>
            )}

            {/* CHAVE DA API */}
            <div className="cartao adm-cartao">
                <div className="adm-cabeca">
                    <div>
                        <h2>Chave da API</h2>
                        <p className="sub">A chave que o aplicativo usa para falar com o servidor (header x-api-key).</p>
                    </div>
                    <span className={`selo ${resumo.apiKey.definida ? "tom-ok" : "tom-danger"}`}>
                        {resumo.apiKey.definida ? `Definida · ${resumo.apiKey.final}` : "Não definida"}
                    </span>
                </div>

                {apiKeyVisivel !== null ? (
                    <div className="cfg-chave">
                        <input className="mono" value={apiKeyVisivel} readOnly onFocus={(e) => e.target.select()} aria-label="Chave da API" />
                        <button className="botao secundario compacto" type="button" onClick={() => void copiar(apiKeyVisivel)}>Copiar</button>
                        <button className="botao secundario compacto" type="button" onClick={() => setApiKeyVisivel(null)}>Esconder</button>
                    </div>
                ) : (
                    <button className="botao secundario compacto" type="button" disabled={!resumo.apiKey.definida} onClick={mostrarApiKey}>
                        <Icone nome="cadeado" classe="pequeno" /> Mostrar chave atual
                    </button>
                )}

                <form className="cfg-form" onSubmit={trocarApiKey}>
                    <label className="campo">
                        <span>Chave nova</span>
                        <div className="cfg-chave">
                            <input className="mono" autoComplete="off" spellCheck={false} placeholder={`De ${API_KEY_MIN} a ${API_KEY_MAX} caracteres`} value={novaApiKey} onChange={(e) => setNovaApiKey(e.target.value)} />
                            <button className="botao secundario compacto" type="button" onClick={() => setNovaApiKey(gerarChave())}>Gerar</button>
                        </div>
                        <small>Vale na hora. O aplicativo de cada celular precisa da chave nova (Configurações &gt; API do servidor).</small>
                    </label>
                    <div className="adm-acoes">
                        <button className="botao" type="submit" disabled={!novaApiKey.trim()}>Trocar chave</button>
                    </div>
                </form>
            </div>

            {/* MAPTILER */}
            <div className="cartao adm-cartao">
                <div className="adm-cabeca">
                    <div>
                        <h2>Mapa (MapTiler)</h2>
                        <p className="sub">Estilo do mapa do painel. Sem a chave, o mapa usa o OpenStreetMap.</p>
                    </div>
                    <span className={`selo ${resumo.mapTilerKey.definida ? "tom-ok" : "tom-neutral"}`}>
                        {resumo.mapTilerKey.definida ? `MapTiler · ${resumo.mapTilerKey.final}` : "OpenStreetMap"}
                    </span>
                </div>

                <form
                    className="cfg-form"
                    onSubmit={(e) => {
                        e.preventDefault();

                        if (!/^[A-Za-z0-9_-]{8,128}$/.test(novaMapTiler.trim())) {
                            return avisar("A chave do MapTiler tem de 8 a 128 letras, números, _ ou -.", { tom: "erro", titulo: "MapTiler" });
                        }

                        salvarMapTiler(novaMapTiler.trim());
                    }}
                >
                    <label className="campo">
                        <span>{resumo.mapTilerKey.definida ? "Chave nova" : "Chave do MapTiler"}</span>
                        <input className="mono" autoComplete="off" spellCheck={false} placeholder="Chave da conta em cloud.maptiler.com" value={novaMapTiler} onChange={(e) => setNovaMapTiler(e.target.value)} />
                        <small>Vale na hora; quem estiver com o painel aberto vê o mapa novo ao recarregar a página.</small>
                    </label>
                    <div className="adm-acoes">
                        {resumo.mapTilerKey.definida && (
                            <button className="botao secundario" type="button" onClick={() => salvarMapTiler("")}>Remover (usar OpenStreetMap)</button>
                        )}
                        <button className="botao" type="submit" disabled={!novaMapTiler.trim()}>Salvar chave</button>
                    </div>
                </form>
            </div>

            {/* PORTAS */}
            <div className="cartao adm-cartao">
                <div className="adm-cabeca">
                    <div>
                        <h2>Portas</h2>
                        <p className="sub">As portas que o servidor abre. Mudanças só valem depois de reiniciar o servidor.</p>
                    </div>
                </div>

                <form className="cfg-form" onSubmit={salvarPortas}>
                    <div className="cfg-portas">
                        <label className="campo">
                            <span>TCP · rastreadores</span>
                            <input inputMode="numeric" value={tcp} onChange={(e) => setTcp(e.target.value.replace(/\D/g, ""))} />
                            <small>Em uso: {portas.tcp.emUso}. É para onde o J16 manda (configurado nele por SMS).</small>
                        </label>
                        <label className="campo">
                            <span>HTTP · painel, API e WebSocket</span>
                            <input inputMode="numeric" value={http} onChange={(e) => setHttp(e.target.value.replace(/\D/g, ""))} />
                            <small>Em uso: {portas.http.emUso}. Endereço do painel e URL da API no aplicativo.</small>
                        </label>
                    </div>
                    <div className="adm-acoes">
                        <button className="botao secundario" type="button" onClick={() => preencherPortas(resumo)}>Desfazer</button>
                        <button className="botao" type="submit" disabled={tcp === String(portas.tcp.salva) && http === String(portas.http.salva)}>Salvar portas</button>
                    </div>
                </form>
            </div>

            {pedidoSenha && <ModalSenha pedido={pedidoSenha} aoFechar={() => setPedidoSenha(null)} />}
        </>
    );
}
