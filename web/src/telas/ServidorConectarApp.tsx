// web/src/telas/ServidorConectarApp.tsx
//
// Aba Conectar app da tela Servidor (só admin): gera um QR que o
// aplicativo lê em Configurações > Servidor para se configurar sozinho.
//   - URL da API: o endereço que o CELULAR usa para chegar aqui (IP da
//     rede ou DNS). Fica salva no servidor (data/conectar-app.json).
//   - Rastreadores: quais da lista do admin vão para o app.
//   - QR: { app, v, url, token }. A chave da API NÃO vai no QR: o app
//     troca o token (10 min, uso único) pela chave e pelos rastreadores
//     em POST /api/app/pareamento. Gerar pede a senha do admin, como
//     "Mostrar chave atual" na aba Configuração.
// Rotas em /admin/api/conectar-app (api/adminRoutes.js).

import qrcode from "qrcode-generator";
import { useEffect, useState, type FormEvent } from "react";
import { pedir } from "../api";
import { avisar } from "../componentes/ui";
import { Icone } from "../icones";
import type { Tom } from "../tipos";
import { ModalSenha, type PedidoDeSenha } from "./ServidorConfig";

const CONSULTA_MS = 2000;

interface Dados {
    url: string | null;
    sugestoes: string[];
    apiKeyDefinida: boolean;
    rastreadores: { id: string; nome: string; imeiExibicao: string }[];
}

interface QrGerado {
    qr: string;
    token: string;
    url: string;
    expiraEm: string;
    rastreadores: number;
}

/**
 * Quão protegida fica a conexão do app (getApiUrlSecurity do app, em
 * src/services/storage/apiConfigStorage.ts).
 */
function seguranca(url: string): [string, Tom] {
    const http = /^http:\/\/([^/:]+)/i.exec(url.trim());

    if (!http) {
        return /^https:\/\//i.test(url.trim()) || !/^[a-z]+:\/\//i.test(url.trim())
            ? ["Criptografada (https)", "ok"]
            : ["", "neutral"];
    }

    const host = http[1].toLowerCase();

    const local =
        host === "localhost" ||
        /^127\./.test(host) ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
        // Faixa usada por VPNs como Tailscale (CGNAT).
        /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);

    return local ? ["Rede local (Wi-Fi ou VPN)", "info"] : ["Sem criptografia pela internet", "warn"];
}

function svgDoQr(texto: string) {
    const qr = qrcode(0, "M");

    qr.addData(texto);
    qr.make();

    return qr.createSvgTag({ cellSize: 5, margin: 3 });
}

function hora(iso: string) {
    return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function ConectarApp({ visivel }: { visivel: boolean }) {
    const [dados, setDados] = useState<Dados | null>(null);
    const [erro, setErro] = useState<string | null>(null);
    const [url, setUrl] = useState("");
    const [escolhidos, setEscolhidos] = useState<Set<string>>(new Set());
    const [qr, setQr] = useState<QrGerado | null>(null);
    const [usadoEm, setUsadoEm] = useState<string | null>(null);
    const [agora, setAgora] = useState(Date.now());
    const [pedidoSenha, setPedidoSenha] = useState<PedidoDeSenha | null>(null);

    const restante = qr ? Math.max(0, Date.parse(qr.expiraEm) - agora) : 0;
    const vencido = Boolean(qr) && !usadoEm && restante <= 0;

    // Carrega na primeira vez que a aba aparece. Sem URL salva, sugere o
    // endereço em que o painel foi aberto (ou o IP da rede local).
    useEffect(() => {
        if (!visivel || dados) return;

        pedir<Dados>("GET", "/admin/api/conectar-app")
            .then((d) => {
                setDados(d);
                setUrl(d.url ?? d.sugestoes[0] ?? "");
                setEscolhidos(new Set(d.rastreadores.map((t) => t.id)));
                setErro(null);
            })
            .catch((falha: Error) => setErro(falha.message));
    }, [visivel]);

    // Relógio da validade e consulta: o app já leu o QR?
    useEffect(() => {
        if (!qr || usadoEm || vencido || !visivel) return;

        let vivo = true;

        const relogio = setInterval(() => setAgora(Date.now()), 1000);

        const consulta = setInterval(async () => {
            try {
                const estado = await pedir<{ usadoEm: string | null }>("GET", `/admin/api/conectar-app/qr/estado?t=${encodeURIComponent(qr.token)}`);

                if (vivo && estado.usadoEm) setUsadoEm(estado.usadoEm);
            } catch {
                /* tenta de novo na próxima consulta */
            }
        }, CONSULTA_MS);

        return () => {
            vivo = false;
            clearInterval(relogio);
            clearInterval(consulta);
        };
    }, [qr, usadoEm, vencido, visivel]);

    /** Mudou a URL ou a lista: o QR na tela deixaria de valer o que mostra. */
    function descartarQr() {
        setQr(null);
        setUsadoEm(null);
    }

    function mudarUrl(nova: string) {
        setUrl(nova);
        descartarQr();
    }

    function alternar(id: string) {
        setEscolhidos((atual) => {
            const novo = new Set(atual);

            if (novo.has(id)) novo.delete(id);
            else novo.add(id);

            return novo;
        });
        descartarQr();
    }

    function marcarTodos(marcar: boolean) {
        setEscolhidos(new Set(marcar && dados ? dados.rastreadores.map((t) => t.id) : []));
        descartarQr();
    }

    function gerar(evento: FormEvent) {
        evento.preventDefault();

        if (!url.trim()) {
            return avisar("Digite a URL da API que o celular vai usar.", { tom: "erro", titulo: "Conectar app" });
        }

        setPedidoSenha({
            titulo: "Gerar QR do aplicativo",
            texto: "O aplicativo que ler este QR recebe a chave da API, que dá acesso a todos os rastreadores do servidor. Confirme com a sua senha.",
            acao: async (senha) => {
                const gerado = await pedir<QrGerado>(
                    "POST",
                    "/admin/api/conectar-app/qr",
                    { senha, url, rastreadores: [...escolhidos] },
                    { sairSe401: false }
                );

                setQr(gerado);
                setUsadoEm(null);
                setAgora(Date.now());
                setUrl(gerado.url);
                setDados((d) => (d ? { ...d, url: gerado.url } : d));
            },
        });
    }

    // --------------------------------------------------------------
    // DESENHO
    // --------------------------------------------------------------

    if (erro) {
        return <div className="cartao adm-cartao largo"><p className="aviso erro">Não consegui abrir a aba: {erro}</p></div>;
    }

    if (!dados) {
        return <div className="cartao adm-cartao largo"><div className="girando" /></div>;
    }

    const [rotuloSeguranca, tomSeguranca] = seguranca(url);
    const sugestoes = dados.sugestoes.filter((s) => s !== url);
    const minutos = Math.floor(restante / 60000);
    const segundos = String(Math.floor((restante % 60000) / 1000)).padStart(2, "0");

    let areaQr;

    if (usadoEm) {
        areaQr = (
            <div className="cnx-feito">
                <Icone nome="ok" />
                <p><b>Aplicativo conectado às {hora(usadoEm)}.</b></p>
                <p className="muted">Ele recebeu a URL, a chave da API e {qr?.rastreadores ?? 0} rastreador(es). O QR não vale mais.</p>
            </div>
        );
    } else if (vencido) {
        areaQr = <p className="aviso info">O QR code venceu. Clique em <b>Gerar outro</b>.</p>;
    } else if (qr) {
        areaQr = (
            <div className="qr-imagem" role="img" aria-label="QR code para conectar o aplicativo"
                // SVG gerado pela biblioteca a partir da URL e do token.
                dangerouslySetInnerHTML={{ __html: svgDoQr(qr.qr) }} />
        );
    } else {
        areaQr = (
            <div className="cnx-vazio muted">
                <Icone nome="qr" />
                <p>Confira a URL e os rastreadores e clique em <b>Gerar QR code</b>.</p>
            </div>
        );
    }

    return (
        <>
            {!dados.apiKeyDefinida && (
                <div className="aviso-config adm-cartao largo">
                    <strong>Defina a chave da API primeiro</strong>
                    O QR entrega a chave da API ao aplicativo. Crie uma na aba Configuração.
                </div>
            )}

            {/* URL + RASTREADORES */}
            <form className="cartao adm-cartao" onSubmit={gerar}>
                <div className="adm-cabeca">
                    <div>
                        <h2>Conectar o aplicativo</h2>
                        <p className="sub">No celular: Configurações › Servidor › <b>Ler QR do servidor</b>. O app salva a URL e a chave da API e adiciona os rastreadores.</p>
                    </div>
                </div>

                <label className="campo cnx-campo">
                    <span>URL da API</span>
                    <div className="cfg-chave">
                        <input className="mono" autoComplete="off" spellCheck={false} placeholder="http://192.168.1.17:3000 ou https://meu.dns.com" value={url} onChange={(e) => mudarUrl(e.target.value)} />
                    </div>
                    <small>
                        O endereço que o <b>celular</b> usa para chegar a este servidor: o IP da rede (Wi-Fi ou VPN) ou um DNS, com a porta.
                        Se mudar, gere um QR novo e leia de novo no app.
                    </small>
                </label>

                {rotuloSeguranca && (
                    <div className="cnx-selo">
                        <span className={`selo tom-${tomSeguranca}`}>{rotuloSeguranca}</span>
                    </div>
                )}

                {sugestoes.length > 0 && (
                    <div className="cnx-sugestoes">
                        <span className="muted pequeno">Sugestões:</span>
                        {sugestoes.map((s) => (
                            <button key={s} type="button" className="botao secundario compacto mono" onClick={() => mudarUrl(s)}>{s}</button>
                        ))}
                    </div>
                )}

                <div className="campo cnx-campo">
                    <span>Rastreadores que vão para o app ({escolhidos.size} de {dados.rastreadores.length})</span>
                    {dados.rastreadores.length === 0 ? (
                        <p className="muted pequeno">A sua lista está vazia. Adicione rastreadores na tela Início; o app pode ser conectado mesmo assim.</p>
                    ) : (
                        <>
                            <div className="usu-escolha">
                                {dados.rastreadores.map((t) => (
                                    <label key={t.id} className="usu-check">
                                        <input type="checkbox" checked={escolhidos.has(t.id)} onChange={() => alternar(t.id)} />
                                        <b>{t.nome}</b>
                                        <span className="muted mono-pequeno">{t.imeiExibicao}</span>
                                    </label>
                                ))}
                            </div>
                            <div className="cnx-marcar">
                                <button type="button" className="link" onClick={() => marcarTodos(true)}>Marcar todos</button>
                                <button type="button" className="link" onClick={() => marcarTodos(false)}>Desmarcar todos</button>
                            </div>
                        </>
                    )}
                    <small>No app, quem já tem o mesmo IMEI fica como está (nome e número do chip). Os novos entram sem o número do chip: dá para preencher depois para usar SMS.</small>
                </div>

                <div className="adm-acoes cnx-acoes">
                    <button className="botao" type="submit" disabled={!dados.apiKeyDefinida || !url.trim()}>
                        <Icone nome="qr" classe="pequeno" /> {qr ? "Gerar outro" : "Gerar QR code"}
                    </button>
                </div>
            </form>

            {/* QR */}
            <div className="cartao adm-cartao">
                <div className="adm-cabeca">
                    <div>
                        <h2>QR code</h2>
                        <p className="sub">Vale por 10 minutos e para um celular. A chave da API não vai no QR.</p>
                    </div>
                    {qr && !usadoEm && !vencido && <span className="selo tom-info">Aguardando o app</span>}
                </div>
                <div className="qr-area">{areaQr}</div>
                <p className="qr-endereco muted">{qr && !usadoEm && !vencido ? qr.url : ""}</p>
                <p className="qr-validade muted">{qr && !usadoEm && !vencido ? `Válido por mais ${minutos}:${segundos}` : ""}</p>
            </div>

            {pedidoSenha && <ModalSenha pedido={pedidoSenha} aoFechar={() => setPedidoSenha(null)} />}
        </>
    );
}
