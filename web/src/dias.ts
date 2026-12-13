// web/src/dias.ts
//
// Datas do Histórico no horário de Brasília (UTC-3, sem horário de
// verão, igual ao servidor) e o resumo das posições de um dia. Porte de
// src/utils/dayTrack.ts do app: mudou lá, mude aqui.

const BRASILIA_MS = -3 * 60 * 60 * 1000;
const DIA_MS = 24 * 60 * 60 * 1000;

// Distância entre dois pontos seguidos acima disso = salto do GPS (mesmo
// filtro do servidor ao somar as rotas).
const SALTO_MAXIMO_KM = 5;

// O servidor guarda RETENCAO_DIAS = 366: hoje e os 365 dias anteriores.
export const DIAS_DE_HISTORICO = 365;

/** Hoje, "AAAA-MM-DD", no horário de Brasília. */
export function hoje(): string {
    return new Date(Date.now() + BRASILIA_MS).toISOString().slice(0, 10);
}

/** Soma `dias` a uma data "AAAA-MM-DD". */
export function somarDias(dia: string, dias: number): string {
    return new Date(Date.parse(`${dia}T12:00:00Z`) + dias * DIA_MS).toISOString().slice(0, 10);
}

/** Primeiro dia que o servidor ainda guarda. */
export function primeiroDia(): string {
    return somarDias(hoje(), -DIAS_DE_HISTORICO);
}

/** "Hoje", "Ontem" ou "seg., 05/10". */
export function rotuloDia(dia: string): string {
    if (dia === hoje()) return "Hoje";
    if (dia === somarDias(hoje(), -1)) return "Ontem";

    return new Date(`${dia}T12:00:00Z`).toLocaleDateString("pt-BR", {
        weekday: "short",
        day: "2-digit",
        month: "2-digit",
        timeZone: "UTC",
    });
}

/** "Sábado, 31 de outubro de 2026" */
export function diaPorExtenso(dia: string): string {
    return primeiraMaiuscula(new Date(`${dia}T12:00:00Z`).toLocaleDateString("pt-BR", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
    }));
}

/** "outubro de 2026" -> "Outubro de 2026" */
export function primeiraMaiuscula(texto: string): string {
    return texto.charAt(0).toUpperCase() + texto.slice(1);
}

/** Posição do trajeto do dia (GET /api/tracker/:imei/positions). */
export interface PosicaoDoDia {
    latitude: number;
    longitude: number;
    velocidade?: number;
    satelites?: number;
    timestamp: string;
    /** Chegou depois (buffer do rastreador ao voltar o sinal). */
    atrasado?: boolean;
}

function distanciaKm(a: PosicaoDoDia, b: PosicaoDoDia) {
    const rad = Math.PI / 180;
    const dLat = (b.latitude - a.latitude) * rad;
    const dLon = (b.longitude - a.longitude) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;

    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export interface ResumoDoDia {
    total: number;
    atrasadas: number;
    km: number;
    velocidadeMax: number;
    primeira: string | null;
    ultima: string | null;
}

export function resumirDia(pontos: PosicaoDoDia[]): ResumoDoDia {
    let km = 0;
    let velocidadeMax = 0;
    let atrasadas = 0;

    pontos.forEach((ponto, i) => {
        if (ponto.atrasado) atrasadas += 1;

        velocidadeMax = Math.max(velocidadeMax, Number(ponto.velocidade) || 0);

        if (i > 0) {
            const passo = distanciaKm(pontos[i - 1], ponto);

            if (passo < SALTO_MAXIMO_KM) km += passo;
        }
    });

    return {
        total: pontos.length,
        atrasadas,
        km,
        velocidadeMax,
        primeira: pontos[0]?.timestamp ?? null,
        ultima: pontos[pontos.length - 1]?.timestamp ?? null,
    };
}
