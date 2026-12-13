// web/src/componentes/RastreadorModal.tsx
//
// Modal "Novo rastreador" / "Editar rastreador" (AddTrackerModal do
// app, sem o número do chip: as funções SMS ficam só no app).
//
// Duas formas de adicionar:
//   - Digitar: nome + IMEI;
//   - Pelo celular: QR code com o endereço /adicionar?t=<token>. O
//     celular, na mesma rede, abre a página e cadastra; este modal
//     consulta /web/api/qr/estado e avisa assim que chegar.

import qrcode from "qrcode-generator";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import { atualizarServidor, carregarRastreadores, selecionar } from "../estado";
import { Icone } from "../icones";
import type { Rastreador } from "../tipos";
import { avisar, Modal } from "./ui";

const IMEI_TAMANHO = 15;
const NOME_MAX = 25;
const CONSULTA_QR_MS = 2000;

/** Resposta do servidor ao cadastrar (a lista + se o IMEI já se comunicou). */
interface Salvo extends Rastreador {
    conhecido?: boolean;
}

function aviso(salvo: Salvo) {
    if (salvo.conhecido === false) {
        avisar(
            "Este IMEI ainda não se comunicou com o servidor. Confira o número e se o rastreador está ligado; ele aparece online assim que se conectar.",
            { tom: "alerta", titulo: `${salvo.nome} adicionado`, duracaoMs: 9000 }
        );
    } else {
        avisar(`${salvo.nome} adicionado.`, { tom: "ok" });
    }
}

// ------------------------------------------------------------------
// FORMULÁRIO (digitar)
// ------------------------------------------------------------------

function Formulario({ rastreador, aoSalvar, aoCancelar }: {
    rastreador: Rastreador | null;
    aoSalvar: (salvo: Salvo) => Promise<void>;
    aoCancelar: () => void;
}) {
    const [nome, setNome] = useState(rastreador?.nome ?? "");
    const [imei, setImei] = useState(rastreador?.imeiExibicao ?? "");
    const [erro, setErro] = useState("");
    const [enviando, setEnviando] = useState(false);
    const campoNome = useRef<HTMLInputElement>(null);
    const campoImei = useRef<HTMLInputElement>(null);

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
            setErro(`IMEI inválido. O IMEI deve ter ${IMEI_TAMANHO} dígitos (tem ${imei.length}).`);
            campoImei.current?.focus();
            return;
        }

        setEnviando(true);

        try {
            const salvo = rastreador
                ? await api.put<Salvo>(`/web/api/rastreadores/${rastreador.id}`, { nome: nomeLimpo, imei })
                : await api.post<Salvo>("/web/api/rastreadores", { nome: nomeLimpo, imei });

            await aoSalvar(salvo);
        } catch (falha) {
            setErro((falha as Error).message);
            setEnviando(false);
        }
    }

    return (
        <form className="form-rastreador" noValidate onSubmit={enviar}>
            <label className="campo">
                <span>Nome</span>
                <input ref={campoNome} type="text" maxLength={NOME_MAX} autoComplete="off" placeholder="Ex.: Moto, Carro da Ana" value={nome} onChange={(e) => setNome(e.target.value)} />
            </label>
            <label className="campo">
                <span>IMEI (15 dígitos)</span>
                <input
                    ref={campoImei}
                    type="text"
                    inputMode="numeric"
                    maxLength={IMEI_TAMANHO}
                    autoComplete="off"
                    placeholder="000000000000000"
                    value={imei}
                    onChange={(e) => setImei(e.target.value.replace(/\D/g, "").slice(0, IMEI_TAMANHO))}
                />
                <small>Na etiqueta do aparelho ou na caixa. Também vem na resposta do SMS <b>PARAM#</b>, na linha <b>IMEI:</b>.</small>
            </label>
            {erro && <p className="aviso erro" role="alert">{erro}</p>}
            <div className="modal-acoes">
                <button className="botao secundario" type="button" onClick={aoCancelar}>Cancelar</button>
                <button className="botao" type="submit" disabled={enviando}>{rastreador ? "Salvar" : "Adicionar"}</button>
            </div>
        </form>
    );
}

// ------------------------------------------------------------------
// QR CODE (pelo celular)
// ------------------------------------------------------------------

function svgDoQr(url: string) {
    const qr = qrcode(0, "M");

    qr.addData(url);
    qr.make();

    return qr.createSvgTag({ cellSize: 6, margin: 3 });
}

function PainelQr({ aoAdicionar }: { aoAdicionar: (salvo: Salvo) => Promise<void> }) {
    const [carregando, setCarregando] = useState(true);
    const [erro, setErro] = useState<string | null>(null);
    const [token, setToken] = useState<string | null>(null);
    const [enderecos, setEnderecos] = useState<string[]>([]);
    const [url, setUrl] = useState("");
    const [expiraEm, setExpiraEm] = useState(0);
    const [agora, setAgora] = useState(Date.now());
    const [geracao, setGeracao] = useState(0);
    const aoAdicionarAtual = useRef(aoAdicionar);

    aoAdicionarAtual.current = aoAdicionar;

    const restante = Math.max(0, expiraEm - agora);
    const vencido = Boolean(token) && restante <= 0;

    // Gera (e a cada "Gerar outro", gera de novo: cada QR anula o anterior).
    useEffect(() => {
        let vivo = true;

        setCarregando(true);
        setErro(null);
        setToken(null);
        setUrl("");

        api.post<{ token: string; expiraEm: string; enderecos: string[] }>("/web/api/qr")
            .then((qr) => {
                if (!vivo) return;

                if (qr.enderecos.length === 0) {
                    setErro("Não encontrei um endereço de rede local neste servidor para o celular abrir. Abra o painel pelo IP da máquina (ex.: http://192.168.0.15:3000) e tente de novo.");
                    return;
                }

                setToken(qr.token);
                setExpiraEm(Date.parse(qr.expiraEm));
                setAgora(Date.now());
                setEnderecos(qr.enderecos);
                setUrl(qr.enderecos[0]);
            })
            .catch((falha: Error) => vivo && setErro(falha.message))
            .finally(() => vivo && setCarregando(false));

        return () => {
            vivo = false;
        };
    }, [geracao]);

    // Relógio da validade e consulta: o celular já cadastrou?
    useEffect(() => {
        if (!token || vencido) return;

        let vivo = true;

        const relogio = setInterval(() => setAgora(Date.now()), 1000);

        const consulta = setInterval(async () => {
            try {
                const estadoQr = await api.get<{ adicionado?: Salvo }>(`/web/api/qr/estado?t=${encodeURIComponent(token)}`);

                if (estadoQr.adicionado && vivo) {
                    vivo = false;
                    clearInterval(consulta);
                    clearInterval(relogio);
                    await aoAdicionarAtual.current(estadoQr.adicionado);
                }
            } catch {
                /* tenta de novo na próxima consulta */
            }
        }, CONSULTA_QR_MS);

        return () => {
            vivo = false;
            clearInterval(relogio);
            clearInterval(consulta);
        };
    }, [token, vencido]);

    let area;

    if (carregando) {
        area = <div className="girando" />;
    } else if (erro) {
        area = <p className="aviso erro">{erro}</p>;
    } else if (vencido) {
        area = <p className="aviso info">O QR code venceu. Clique em <b>Gerar outro</b>.</p>;
    } else if (url) {
        area = (
            <div className="qr-imagem" role="img" aria-label="QR code para adicionar rastreador"
                // SVG gerado pela biblioteca a partir do endereço do servidor.
                dangerouslySetInnerHTML={{ __html: svgDoQr(url) }} />
        );
    }

    const minutos = Math.floor(restante / 60000);
    const segundos = String(Math.floor((restante % 60000) / 1000)).padStart(2, "0");

    return (
        <div className="qr-painel">
            <p className="muted">Leia o QR code com a câmera do celular. Ele abre uma página para digitar o nome e o IMEI, e o rastreador aparece aqui na hora.</p>
            <div className="qr-area">{area}</div>
            {enderecos.length > 1 && !erro && (
                <label className="campo">
                    <span>Endereço que o celular vai abrir</span>
                    <select value={url} onChange={(e) => setUrl(e.target.value)}>
                        {enderecos.map((e) => <option key={e} value={e}>{new URL(e).host}</option>)}
                    </select>
                    <small>Escolha o IP da mesma rede (Wi-Fi) do celular.</small>
                </label>
            )}
            <p className="qr-endereco muted">{!carregando && !erro && !vencido ? url : ""}</p>
            <p className="qr-validade muted">{token && !vencido ? `Válido por mais ${minutos}:${segundos}` : ""}</p>
            <p className="aviso info">O celular precisa estar na mesma rede do servidor. O QR code vale por 10 minutos e para um rastreador.</p>
            <div className="modal-acoes">
                <button className="botao secundario" type="button" onClick={() => setGeracao((g) => g + 1)}>
                    <Icone nome="atualizar" /> Gerar outro
                </button>
            </div>
        </div>
    );
}

// ------------------------------------------------------------------
// MODAL
// ------------------------------------------------------------------

/** Sem `rastreador` = novo (com a aba do QR). */
export function RastreadorModal({ rastreador, aoFechar }: { rastreador: Rastreador | null; aoFechar: () => void }) {
    const [aba, setAba] = useState<"digitar" | "celular">("digitar");

    // O QR só é gerado quando a aba é aberta pela primeira vez.
    const [qrAberto, setQrAberto] = useState(false);

    async function concluir(salvo: Salvo, comAviso: boolean) {
        aoFechar();
        await carregarRastreadores();
        atualizarServidor();

        if (!rastreador) {
            selecionar(salvo.id);
        }

        if (comAviso) {
            aviso(salvo);
        }
    }

    function abrirAba(nome: "digitar" | "celular") {
        setAba(nome);

        if (nome === "celular") setQrAberto(true);
    }

    return (
        <Modal titulo={rastreador ? "Editar rastreador" : "Novo rastreador"} largura={460} aoFechar={aoFechar}>
            <div>
                {!rastreador && (
                    <div className="abas-modal" role="tablist">
                        <button className={`aba ${aba === "digitar" ? "ativa" : ""}`} type="button" role="tab" onClick={() => abrirAba("digitar")}>
                            <Icone nome="digitar" /> Digitar
                        </button>
                        <button className={`aba ${aba === "celular" ? "ativa" : ""}`} type="button" role="tab" onClick={() => abrirAba("celular")}>
                            <Icone nome="qr" /> Pelo celular
                        </button>
                    </div>
                )}
                <div className={aba === "digitar" ? "" : "oculto"}>
                    <Formulario
                        rastreador={rastreador}
                        aoCancelar={aoFechar}
                        aoSalvar={(salvo) => concluir(salvo, !rastreador || salvo.conhecido === false)}
                    />
                </div>
                {qrAberto && (
                    <div className={aba === "celular" ? "" : "oculto"}>
                        <PainelQr aoAdicionar={(salvo) => concluir(salvo, true)} />
                    </div>
                )}
            </div>
        </Modal>
    );
}
