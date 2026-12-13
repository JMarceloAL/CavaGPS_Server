// web/src/relatorio.ts
//
// Relatório por período (GET /api/tracker/:imei/report): tipos da
// resposta, períodos, formatação dos números, custo de combustível e o
// CSV exportado. Porte de src/services/api/reports.ts,
// src/screens/Reports/format.ts e reportExport.ts do app: mudou lá,
// mude aqui.

import { hoje, somarDias } from "./dias";
import { aparenciaEvento, formatarHora } from "./status";

// ------------------------------------------------------------------
// RESPOSTA DO SERVIDOR (data/reportBuilder.js)
// ------------------------------------------------------------------

export interface DiaDoRelatorio {
    date: string;
    distanceKm: number;
    movingSeconds: number;
    maxSpeed: number;
    routes: number;
    firstDepartureAt?: string | null;
    lastArrivalAt?: string | null;
    events?: number;
}

export interface TotaisDoRelatorio {
    distanceKm: number;
    movingSeconds: number;
    maxSpeed: number;
    routes: number;
    activeDays: number;
    events?: number;
}

export interface RotaDoRelatorio {
    id: string;
    startedAt: string;
    finishedAt: string;
    durationSeconds: number;
    distanceKm: number;
    maxSpeed: number;
}

/** Km, tempo e rotas de um período do dia ou de um dia da semana. */
export interface Uso {
    distanceKm: number;
    movingSeconds: number;
    routes: number;
}

export interface LocalDeParada {
    latitude: number;
    longitude: number;
    count: number;
    stoppedSeconds: number;
    lastAt: string;
}

export interface Relatorio {
    imei: string;
    from: string;
    to: string;
    totals: TotaisDoRelatorio;
    days: DiaDoRelatorio[];
    /** Rotas do período, mais recente primeiro. */
    routes: RotaDoRelatorio[];
    averages?: {
        kmPerActiveDay: number;
        avgSpeedKmh: number;
        avgRouteKm: number;
        avgRouteSeconds: number;
    };
    highlights?: {
        longestRoute: RotaDoRelatorio | null;
        longestDurationRoute: RotaDoRelatorio | null;
    };
    /** madrugada (0–6h), manha, tarde, noite: horário de Brasília. */
    dayParts?: (Uso & { key: string; label: string })[];
    /** 0 = domingo … 6 = sábado. */
    weekdays?: (Uso & { weekday: number })[];
    events?: {
        total: number;
        byType: { type: string; title: string; count: number }[];
    };
    /** Do fim de uma rota ao começo da seguinte. */
    stops?: {
        count: number;
        stoppedSeconds: number;
        longest: { latitude: number; longitude: number; startedAt: string; endedAt: string; seconds: number } | null;
        places: LocalDeParada[];
    };
    /** Período anterior de mesmo tamanho, para comparar. */
    previous?: { from: string; to: string; totals: TotaisDoRelatorio } | null;
}

// ------------------------------------------------------------------
// PERÍODOS
// ------------------------------------------------------------------

export type ChavePeriodo = "7d" | "30d" | "mes" | "mesPassado" | "ano" | "12m" | "personalizado";

export const PERIODOS: { chave: ChavePeriodo; rotulo: string }[] = [
    { chave: "7d", rotulo: "7 dias" },
    { chave: "30d", rotulo: "30 dias" },
    { chave: "mes", rotulo: "Este mês" },
    { chave: "mesPassado", rotulo: "Mês passado" },
    { chave: "ano", rotulo: "Este ano" },
    { chave: "12m", rotulo: "12 meses" },
    { chave: "personalizado", rotulo: "Personalizado" },
];

// Período máximo que o servidor aceita (e guarda): RETENCAO_DIAS.
export const MAX_DIAS_PERIODO = 366;

export const DIAS_DA_SEMANA = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export interface Intervalo {
    from: string;
    to: string;
}

export function intervaloDoPeriodo(periodo: ChavePeriodo, personalizado: Intervalo | null): Intervalo {
    const dia = hoje();

    switch (periodo) {
        case "30d":
            return { from: somarDias(dia, -29), to: dia };

        case "mes":
            return { from: `${dia.slice(0, 7)}-01`, to: dia };

        case "mesPassado": {
            const ultimoDoAnterior = somarDias(`${dia.slice(0, 7)}-01`, -1);

            return { from: `${ultimoDoAnterior.slice(0, 7)}-01`, to: ultimoDoAnterior };
        }

        case "ano":
            return { from: `${dia.slice(0, 4)}-01-01`, to: dia };

        case "12m":
            return { from: somarDias(dia, -(MAX_DIAS_PERIODO - 1)), to: dia };

        case "personalizado":
            if (personalizado) return personalizado;
            return { from: somarDias(dia, -6), to: dia };

        case "7d":
        default:
            return { from: somarDias(dia, -6), to: dia };
    }
}

/** Primeiro dia que o servidor ainda guarda (antes dele não há base para comparar). */
export function primeiroDiaGuardado(): string {
    return somarDias(hoje(), -(MAX_DIAS_PERIODO - 1));
}

/** Dias entre duas datas "AAAA-MM-DD", contando as duas. */
export function diasNoIntervalo({ from, to }: Intervalo): number {
    return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000) + 1;
}

// ------------------------------------------------------------------
// FORMATAÇÃO
// ------------------------------------------------------------------

/** 12.34 -> "12,3 km"; 123.4 -> "123 km" */
export function km(valor: number): string {
    return `${valor.toFixed(valor >= 100 ? 0 : 1).replace(".", ",")} km`;
}

/** "12 min", "3h 05min", "4d 6h" */
export function duracao(segundos: number): string {
    const horas = Math.floor(segundos / 3600);
    const minutos = Math.round((segundos % 3600) / 60);

    if (horas >= 48) return `${Math.floor(horas / 24)}d ${horas % 24}h`;
    if (horas === 0) return `${minutos} min`;

    return `${horas}h ${String(minutos).padStart(2, "0")}min`;
}

/** 1234.5 -> "R$ 1.234,50" */
export function dinheiro(valor: number): string {
    return `R$ ${valor.toFixed(2).replace(".", ",").replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

/** "2026-10-06" -> "06/10" (ou "06/10/2026") */
export function diaCurto(dia: string, comAno = false): string {
    const [ano, mes, d] = dia.split("-");

    return comAno ? `${d}/${mes}/${ano}` : `${d}/${mes}`;
}

/** "2026-10-06" -> "ter" */
export function diaDaSemana(dia: string): string {
    return ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"][new Date(`${dia}T12:00:00Z`).getUTCDay()];
}

/** "14:32" de um ISO (ou "—"). */
export function hora(iso?: string | null): string {
    return formatarHora(iso) || "—";
}

/** "06/10 07:12" de um ISO (ou "—"). */
export function dataHora(iso?: string | null): string {
    const data = iso ? new Date(iso) : null;

    if (!data || Number.isNaN(data.getTime())) return "—";

    return `${data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${hora(iso)}`;
}

/** "+12%" / "-5%" / "igual" / "novo" em relação ao período anterior (null = sem base). */
export function variacao(atual: number, anterior?: number): string | null {
    if (anterior === undefined) return null;
    if (anterior === 0) return atual > 0 ? "novo" : null;

    const pct = Math.round(((atual - anterior) / anterior) * 100);

    if (pct === 0) return "igual";

    return `${pct > 0 ? "+" : ""}${pct}%`;
}

// Nomes por tipo de alerta no relatório (agrupado, sem nome de cerca).
const ROTULOS_ALERTA: Record<string, string> = {
    SPEEDING: "Excesso de velocidade",
    GEOFENCE_ENTER: "Entrada em cerca virtual",
    GEOFENCE_EXIT: "Saída de cerca virtual",
    IGNITION_FORBIDDEN: "Ignição fora do horário",
    POWER_CUT: "Corte de alimentação",
    OFFLINE: "Rastreador sem comunicação",
    ONLINE: "Comunicação retomada",
    ALARM: "Alarmes do rastreador",
    DEVICE_CONFIG: "Configuração do aparelho",
    CLOCK_OFFSET: "Relógio do rastreador",
    COMMAND: "Comandos enviados",
};

export function rotuloAlerta(tipo: string, titulo: string): string {
    return ROTULOS_ALERTA[tipo] ?? titulo ?? aparenciaEvento({ type: tipo }).rotulo;
}

// ------------------------------------------------------------------
// COMBUSTÍVEL (FuelSettingsModal do app: salvo no navegador, por rastreador)
// ------------------------------------------------------------------
//
// Editado em Relatórios e em Configurações; salvar avisa com o evento
// "cc-combustivel" (as telas continuam montadas e releem).

export interface Combustivel {
    kmPorLitro: number;
    precoLitro: number;
}

const CHAVE_COMBUSTIVEL = "cc_combustivel:";

export function lerCombustivel(idRastreador: string): Combustivel | null {
    try {
        const salvo = JSON.parse(localStorage.getItem(CHAVE_COMBUSTIVEL + idRastreador) || "null");

        return salvo && salvo.kmPorLitro > 0 && salvo.precoLitro > 0 ? salvo : null;
    } catch {
        return null;
    }
}

export function salvarCombustivel(idRastreador: string, combustivel: Combustivel | null) {
    try {
        if (combustivel) {
            localStorage.setItem(CHAVE_COMBUSTIVEL + idRastreador, JSON.stringify(combustivel));
        } else {
            localStorage.removeItem(CHAVE_COMBUSTIVEL + idRastreador);
        }
    } catch {
        /* navegador sem armazenamento: vale só nesta visita */
    }

    window.dispatchEvent(new CustomEvent("cc-combustivel", { detail: idRastreador }));
}

/** Litros e custo estimados para uma distância (null sem consumo configurado). */
export function estimarCombustivel(distancia: number, combustivel: Combustivel | null) {
    if (!combustivel) return null;

    const litros = distancia / combustivel.kmPorLitro;

    return { litros, custo: litros * combustivel.precoLitro };
}

/** "12,5" ou "12.5" -> 12.5 (NaN se inválido). */
export function lerDecimal(texto: string): number {
    return Number(texto.trim().replace(",", "."));
}

/** 12.5 -> "12,5" */
export function decimal(valor: number, casas?: number): string {
    return (casas === undefined ? String(valor) : valor.toFixed(casas)).replace(".", ",");
}

// ------------------------------------------------------------------
// EXPORTAÇÃO
// ------------------------------------------------------------------

/** Nome do arquivo, sem extensão. */
export function nomeDoArquivo(nomeRastreador: string | undefined, relatorio: Relatorio): string {
    // Sem acentos ("João" -> "Joao") e sem espaços.
    const nome = (nomeRastreador || "rastreador").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w-]+/g, "_");

    return `relatorio_${nome}_${relatorio.from}_a_${relatorio.to}`;
}

/** CSV com ";" e vírgula decimal: abre direto no Excel em português. */
export function montarCsv(relatorio: Relatorio, combustivel: Combustivel | null): string {
    const dec = (valor: number) => decimal(valor, 2);
    const estimativa = estimarCombustivel(relatorio.totals.distanceKm, combustivel);

    const linhas = [
        "Data;Distância (km);Tempo em movimento (min);Velocidade máxima (km/h);Rotas;Primeira saída;Última chegada;Alertas",
        ...relatorio.days.map((d) =>
            [
                diaCurto(d.date, true),
                dec(d.distanceKm),
                Math.round(d.movingSeconds / 60),
                d.maxSpeed,
                d.routes,
                d.firstDepartureAt ? hora(d.firstDepartureAt) : "",
                d.lastArrivalAt ? hora(d.lastArrivalAt) : "",
                d.events ?? "",
            ].join(";")
        ),
        [
            "TOTAL",
            dec(relatorio.totals.distanceKm),
            Math.round(relatorio.totals.movingSeconds / 60),
            relatorio.totals.maxSpeed,
            relatorio.totals.routes,
            "",
            "",
            relatorio.totals.events ?? "",
        ].join(";"),
    ];

    if (relatorio.averages) {
        linhas.push(
            "",
            "Médias",
            `Km por dia de uso;${dec(relatorio.averages.kmPerActiveDay)}`,
            `Velocidade média (km/h);${dec(relatorio.averages.avgSpeedKmh)}`,
            `Km por rota;${dec(relatorio.averages.avgRouteKm)}`,
            `Duração média da rota (min);${Math.round(relatorio.averages.avgRouteSeconds / 60)}`
        );
    }

    if (estimativa && combustivel) {
        linhas.push(
            "",
            "Custo estimado",
            `Consumo (km/l);${dec(combustivel.kmPorLitro)}`,
            `Preço do litro (R$);${dec(combustivel.precoLitro)}`,
            `Litros;${dec(estimativa.litros)}`,
            `Custo (R$);${dec(estimativa.custo)}`
        );
    }

    if (relatorio.events?.byType.length) {
        linhas.push("", "Alertas por tipo;Quantidade");
        relatorio.events.byType.forEach((a) => linhas.push(`${rotuloAlerta(a.type, a.title)};${a.count}`));
    }

    if (relatorio.stops?.places.length) {
        linhas.push("", "Locais onde mais parou;Latitude;Longitude;Vezes;Tempo parado (min)");
        relatorio.stops.places.forEach((p, i) =>
            linhas.push(
                [`Local ${i + 1}`, decimal(p.latitude, 5), decimal(p.longitude, 5), p.count, Math.round(p.stoppedSeconds / 60)].join(";")
            )
        );
    }

    linhas.push("", "Rotas;Início;Fim;Distância (km);Duração (min);Velocidade máxima (km/h)");
    relatorio.routes.forEach((r) =>
        linhas.push(["", dataHora(r.startedAt), dataHora(r.finishedAt), dec(r.distanceKm), Math.round(r.durationSeconds / 60), r.maxSpeed].join(";"))
    );

    return linhas.join("\r\n");
}
