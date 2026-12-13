// web/src/adicionar/Adicionar.tsx
//
// Formulário da página do celular: conferindo o QR -> formulário ->
// pronto (ou QR inválido/vencido). Tamanhos do app (botões e campos de
// 50px, ver estilos/adicionar.css).

import { useEffect, useRef, useState, type FormEvent } from "react";

const IMEI_TAMANHO = 15;

type Etapa = "carregando" | "invalido" | "formulario" | "pronto";

interface Cadastrado {
    nome: string;
    imeiExibicao: string;
    conhecido?: boolean;
}

async function lerJson(resposta: Response): Promise<{ error?: string; expiraEm?: string } & Partial<Cadastrado>> {
    try {
        return await resposta.json();
    } catch {
        return {};
    }
}

export function Adicionar() {
    const token = new URLSearchParams(location.search).get("t") || "";

    const [etapa, setEtapa] = useState<Etapa>("carregando");
    const [motivo, setMotivo] = useState("");
    const [expiraEm, setExpiraEm] = useState(0);
    const [agora, setAgora] = useState(Date.now());

    const [nome, setNome] = useState("");
    const [imei, setImei] = useState("");
    const [erro, setErro] = useState("");
    const [enviando, setEnviando] = useState(false);
    const [pronto, setPronto] = useState<Cadastrado | null>(null);

    const campoNome = useRef<HTMLInputElement>(null);
    const campoImei = useRef<HTMLInputElement>(null);

    function invalido(mensagem: string) {
        setMotivo(mensagem);
        setEtapa("invalido");
    }

    // Confere o QR.
    useEffect(() => {
        if (!token) {
            invalido("Endereço incompleto. Leia o QR code de novo.");
            return;
        }

        fetch(`/web/qr/${encodeURIComponent(token)}`, { cache: "no-store" })
            .then(async (resposta) => {
                const dados = await lerJson(resposta);

                if (!resposta.ok) {
                    invalido(dados.error || "QR code vencido ou inválido.");
                    return;
                }

                setExpiraEm(Date.parse(dados.expiraEm || "") || Date.now() + 10 * 60 * 1000);
                setAgora(Date.now());
                setEtapa("formulario");
            })
            .catch(() => invalido("Não consegui falar com o servidor. Confira se o celular está na mesma rede (Wi-Fi) do servidor."));
    }, [token]);

    // Validade do QR.
    useEffect(() => {
        if (etapa !== "formulario") return;

        campoNome.current?.focus();

        const relogio = setInterval(() => setAgora(Date.now()), 1000);

        return () => clearInterval(relogio);
    }, [etapa]);

    const restante = Math.max(0, expiraEm - agora);

    useEffect(() => {
        if (etapa === "formulario" && expiraEm && restante <= 0) {
            invalido("Este QR code venceu. Gere outro no painel.");
        }
    }, [etapa, expiraEm, restante]);

    async function enviar(evento: FormEvent) {
        evento.preventDefault();
        setErro("");

        const nomeLimpo = nome.trim();

        if (!nomeLimpo) {
            setErro("Preencha o nome do rastreador.");
            campoNome.current?.focus();
            return;
        }

        if (imei.length !== IMEI_TAMANHO) {
            setErro(`O IMEI deve ter ${IMEI_TAMANHO} dígitos (tem ${imei.length}).`);
            campoImei.current?.focus();
            return;
        }

        setEnviando(true);

        try {
            const resposta = await fetch(`/web/qr/${encodeURIComponent(token)}`, {
                method: "POST",
                cache: "no-store",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ nome: nomeLimpo, imei }),
            });

            const dados = await lerJson(resposta);

            if (resposta.status === 410) {
                invalido(dados.error || "QR code vencido ou já usado.");
                return;
            }

            if (!resposta.ok) {
                setErro(dados.error || "Não foi possível adicionar.");
                return;
            }

            setPronto({ nome: dados.nome || nomeLimpo, imeiExibicao: dados.imeiExibicao || imei, conhecido: dados.conhecido });
            setEtapa("pronto");
        } catch {
            setErro("Sem conexão com o servidor. Tente de novo.");
        } finally {
            setEnviando(false);
        }
    }

    const minutos = Math.floor(restante / 60000);
    const segundos = String(Math.floor((restante % 60000) / 1000)).padStart(2, "0");

    return (
        <main className="pagina">
            <header className="topo">
                <h1 className="marca"><span className="cava">CAVA</span> Tracker</h1>
                <p className="muted">Adicionar rastreador</p>
            </header>

            {etapa === "carregando" && (
                <section className="cartao bloco centro">
                    <div className="girando" />
                    <p className="muted">Conferindo o QR code…</p>
                </section>
            )}

            {etapa === "invalido" && (
                <section className="cartao bloco">
                    <h2>Não foi possível usar este QR code</h2>
                    <p className="aviso erro">{motivo}</p>
                    <p className="muted">No computador, abra <b>Adicionar rastreador › Pelo celular</b> e leia o QR code novo.</p>
                </section>
            )}

            {etapa === "formulario" && (
                <section className="cartao bloco">
                    <h2>Novo rastreador</h2>
                    <p className="muted pequeno">Ele vai aparecer na hora no painel do computador.</p>

                    <form noValidate onSubmit={enviar}>
                        <label className="campo">
                            <span>Nome</span>
                            <input ref={campoNome} type="text" maxLength={25} autoComplete="off" placeholder="Ex.: Moto, Carro da Ana" required value={nome} onChange={(e) => setNome(e.target.value)} />
                        </label>

                        <label className="campo">
                            <span>IMEI (15 dígitos)</span>
                            <input
                                ref={campoImei}
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                maxLength={IMEI_TAMANHO}
                                autoComplete="off"
                                placeholder="000000000000000"
                                required
                                value={imei}
                                onChange={(e) => setImei(e.target.value.replace(/\D/g, "").slice(0, IMEI_TAMANHO))}
                            />
                            <small>Está na etiqueta do aparelho ou na caixa.</small>
                        </label>

                        {erro && <p className="aviso erro" role="alert">{erro}</p>}

                        <button className="botao largo" type="submit" disabled={enviando}>{enviando ? "Adicionando…" : "Adicionar"}</button>
                    </form>

                    <details className="dica">
                        <summary>Não sabe o IMEI?</summary>
                        <p>
                            Envie um SMS com o texto <b>PARAM#</b> para o número do chip do
                            rastreador. Ele responde com os parâmetros, e o IMEI vem na
                            linha <b>IMEI:</b>. Depois é só copiar os 15 dígitos aqui.
                        </p>
                        <a className="botao secundario largo" href="sms:?&body=PARAM%23">Abrir o SMS com PARAM#</a>
                    </details>

                    <p className="muted pequeno centro">QR code válido por mais {minutos}:{segundos}</p>
                </section>
            )}

            {etapa === "pronto" && pronto && (
                <section className="cartao bloco centro">
                    <div className="sucesso" aria-hidden="true">
                        <svg viewBox="0 0 24 24" className="icone"><path d="M20 6 9 17l-5-5" /></svg>
                    </div>
                    <h2>Rastreador adicionado</h2>
                    <p><b>{pronto.nome}</b><br /><span className="muted">IMEI {pronto.imeiExibicao}</span></p>
                    {pronto.conhecido === false && (
                        <p className="aviso info">
                            Este IMEI ainda não se comunicou com o servidor. Confira se o
                            número está certo e se o rastreador está ligado; ele aparece
                            online assim que se conectar.
                        </p>
                    )}
                    <p className="muted">Já pode fechar esta página. Para adicionar outro, gere um QR code novo no computador.</p>
                </section>
            )}
        </main>
    );
}
