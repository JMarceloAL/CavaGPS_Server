// web/src/vigilante.ts
//
// Modo Vigilante da versão web: enquanto o painel estiver aberto, avisa
// quando o veículo começa a se mover ou quando o servidor gera um
// alerta (velocidade, cerca, ignição, corte de energia...). Mesmas
// regras do useVigilante/movement.ts do app:
//   - movimento = MOVEMENT do servidor, ou velocidade > 3 km/h, ou mais
//     de 30 m da posição de quando o Vigilante foi ligado;
//   - um rastreador por vez.
//
// O aviso aparece na página (com som) e, se o navegador permitir, como
// notificação do sistema. Notificação do navegador só existe em HTTPS
// ou em localhost; num http://192.168.x.x fica só o aviso da página.
// Diferente do app, NÃO funciona com o painel fechado.

import { useSyncExternalStore } from "react";
import { avisar } from "./componentes/ui";
import { doServidor, lerEstado, ouvir, rastreadorDoImei } from "./estado";
import type { Gps, Rastreador } from "./tipos";

const CHAVE = "cc_vigilante";

const DISTANCIA_MOVIMENTO_M = 30;
const VELOCIDADE_MOVIMENTO_KMH = 3;

// Depois de avisar movimento, só avisa de novo depois que parar (ou
// passado esse tempo).
const INTERVALO_MOVIMENTO_MS = 5 * 60 * 1000;

export interface Vigiado {
    id: string;
    imei: string;
    nome: string;
}

let ativo: Vigiado | null = lerAtivo();
let base: Partial<Gps> | null = null;
let ultimoAvisoMovimento = 0;
let audio: AudioContext | null = null;

const inscritos = new Set<() => void>();

function lerAtivo(): Vigiado | null {
    try {
        return JSON.parse(localStorage.getItem(CHAVE) || "null");
    } catch {
        return null;
    }
}

function gravar() {
    try {
        if (ativo) {
            localStorage.setItem(CHAVE, JSON.stringify(ativo));
        } else {
            localStorage.removeItem(CHAVE);
        }
    } catch {
        /* ignora */
    }

    inscritos.forEach((funcao) => funcao());
}

export function vigilanteAtivo(): Vigiado | null {
    return ativo;
}

/** Rastreador vigiado (ou null); a tela redesenha quando muda. */
export function useVigilante(): Vigiado | null {
    return useSyncExternalStore(
        (funcao) => {
            inscritos.add(funcao);
            return () => {
                inscritos.delete(funcao);
            };
        },
        vigilanteAtivo
    );
}

export function notificacaoDisponivel(): boolean {
    return "Notification" in window && window.isSecureContext;
}

export async function ligarVigilante(rastreador: Rastreador) {
    // O clique do usuário libera o som (os navegadores bloqueiam áudio
    // que não veio de um gesto).
    try {
        audio = audio || new AudioContext();
        await audio.resume();
    } catch {
        audio = null;
    }

    if (notificacaoDisponivel() && Notification.permission === "default") {
        try {
            await Notification.requestPermission();
        } catch {
            /* ignora */
        }
    }

    ativo = { id: rastreador.id, imei: rastreador.imei, nome: rastreador.nome };
    base = doServidor(rastreador)?.gps || null;
    ultimoAvisoMovimento = 0;
    gravar();
}

export function desligarVigilante() {
    ativo = null;
    base = null;
    gravar();
}

// ------------------------------------------------------------------
// AVISO
// ------------------------------------------------------------------

function bipe() {
    if (!audio) {
        return;
    }

    try {
        const agora = audio.currentTime;

        [0, 0.25, 0.5].forEach((atraso) => {
            const oscilador = audio!.createOscillator();
            const volume = audio!.createGain();

            oscilador.frequency.value = 880;
            volume.gain.setValueAtTime(0.18, agora + atraso);
            volume.gain.exponentialRampToValueAtTime(0.001, agora + atraso + 0.2);

            oscilador.connect(volume).connect(audio!.destination);
            oscilador.start(agora + atraso);
            oscilador.stop(agora + atraso + 0.2);
        });
    } catch {
        /* sem som */
    }
}

function alertar(titulo: string, texto: string) {
    avisar(texto, { tom: "alerta", titulo, duracaoMs: 0 });
    bipe();

    if (notificacaoDisponivel() && Notification.permission === "granted") {
        try {
            const notificacao = new Notification(titulo, { body: texto, tag: `cc-vigilante-${Date.now()}` });

            notificacao.onclick = () => {
                window.focus();
                location.hash = "#/mapa";
                notificacao.close();
            };
        } catch {
            /* ignora */
        }
    }
}

function distanciaM(a: Partial<Gps>, b: Partial<Gps>) {
    const raio = 6371000;
    const rad = Math.PI / 180;
    const dLat = (b.latitude! - a.latitude!) * rad;
    const dLng = (b.longitude! - a.longitude!) * rad;
    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(a.latitude! * rad) * Math.cos(b.latitude! * rad) * Math.sin(dLng / 2) ** 2;

    return 2 * raio * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function avisarMovimento() {
    if (!ativo || Date.now() - ultimoAvisoMovimento < INTERVALO_MOVIMENTO_MS) {
        return;
    }

    ultimoAvisoMovimento = Date.now();
    alertar("🚨 Movimento detectado", `${ativo.nome} começou a se mover.`);
}

// Vigilante que continuou ligado depois de recarregar a página: o som
// só pode voltar depois de um clique (regra dos navegadores).
document.addEventListener("pointerdown", () => {
    if (ativo && !audio) {
        try {
            audio = new AudioContext();
        } catch {
            audio = null;
        }
    }
});

ouvir((acontecimento) => {
    if (!ativo) {
        return;
    }

    // Rastreador removido da lista: desliga.
    if (acontecimento.tipo === "lista") {
        if (!lerEstado().rastreadores.some((r) => r.id === ativo!.id)) {
            desligarVigilante();
        }
        return;
    }

    if (!("imei" in acontecimento) || acontecimento.imei !== ativo.imei) {
        return;
    }

    // O nome pode ter sido editado.
    ativo.nome = rastreadorDoImei(ativo.imei)?.nome || ativo.nome;

    if (acontecimento.tipo === "movimento") {
        if (acontecimento.moving) {
            avisarMovimento();
        } else {
            ultimoAvisoMovimento = 0;
            base = doServidor(rastreadorDoImei(ativo.imei))?.gps || base;
        }
    }

    if (acontecimento.tipo === "posicao") {
        const gps = acontecimento.gps;

        if (typeof gps.latitude !== "number" || typeof gps.longitude !== "number") {
            return;
        }

        if (!base) {
            base = gps;
            return;
        }

        if (Number(gps.velocidade || 0) > VELOCIDADE_MOVIMENTO_KMH || distanciaM(base, gps) > DISTANCIA_MOVIMENTO_M) {
            avisarMovimento();
        }
    }

    if (acontecimento.tipo === "evento" && acontecimento.evento) {
        alertar(acontecimento.evento.title || "Alerta do rastreador", `${ativo.nome}: ${acontecimento.evento.message || ""}`);
    }
});
