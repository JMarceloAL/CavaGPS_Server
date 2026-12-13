// web/src/status.ts
//
// Textos e tons do status de um rastreador, iguais aos do app
// (src/utils/trackerEvents.ts e src/utils/serverDate.ts do
// CAVA-Tracker-j16). Ao mudar lá, mude aqui também.

import type { NomeIcone } from "./icones";
import type { DadosServidor, DeviceConfig, DeviceStatus, ConfigAlarme, Tom } from "./tipos";

export interface Selo {
    chave: string;
    icone: NomeIcone;
    rotulo: string;
    tom: Tom;
}

export interface LinhaDetalhe {
    rotulo: string;
    valor: string;
    dica?: string;
    tom?: Tom;
}

/** "há 3 min", "há 2 h", "há 5 dias" */
export function formatarHaQuanto(valor: string | number | Date | null | undefined): string {
    if (!valor) {
        return "nunca";
    }

    const diferenca = Date.now() - new Date(valor).getTime();

    if (!Number.isFinite(diferenca)) {
        return "—";
    }

    const minutos = Math.floor(diferenca / 60000);

    if (minutos < 1) return "agora";
    if (minutos < 60) return `há ${minutos} min`;

    const horas = Math.floor(minutos / 60);

    if (horas < 24) return `há ${horas} h`;

    const dias = Math.floor(horas / 24);

    return `há ${dias} ${dias === 1 ? "dia" : "dias"}`;
}

/**
 * O servidor manda o horário do GPS ("dataUTC") como
 * "AAAA-MM-DD HH:mm:ss" em UTC, sem o "Z". Converte para ISO.
 */
export function dataDoServidor(valor: string | undefined): string | undefined {
    if (!valor) {
        return undefined;
    }

    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(valor)) {
        return `${valor.replace(" ", "T")}Z`;
    }

    return valor;
}

/** 14:32 (horário local do navegador). */
export function formatarHora(valor: string | number | Date | null | undefined): string {
    const data = valor ? new Date(valor) : null;

    if (!data || Number.isNaN(data.getTime())) {
        return "";
    }

    return data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/** 4.05 -> "4,05 V" */
export function formatarVolts(valor: number): string {
    return `${valor.toFixed(2).replace(".", ",")} V`;
}

/** 1.234 -> "1,2 km"; 0.35 -> "350 m" */
export function formatarDistancia(km: number): string {
    if (!Number.isFinite(km)) {
        return "—";
    }

    if (km < 1) {
        return `${Math.round(km * 1000)} m`;
    }

    return `${km.toFixed(1).replace(".", ",")} km`;
}

const PONTOS_CARDEAIS = ["N", "NE", "L", "SE", "S", "SO", "O", "NO"];

/** 90 -> "L" */
export function pontoCardeal(graus: number): string {
    return PONTOS_CARDEAIS[Math.round((((graus % 360) + 360) % 360) / 45) % 8];
}

// Nível de tensão do GT06: 0 (desligando) a 6 (muito alta).
const ROTULOS_TENSAO = ["Sem energia", "Crítica", "Muito baixa", "Baixa", "Média", "Boa", "Cheia"];

export function rotuloTensao(nivel: number | undefined): string | null {
    return typeof nivel === "number" && nivel >= 0 && nivel <= 6 ? ROTULOS_TENSAO[nivel] : null;
}

// Sinal GSM do GT06: 0 (sem sinal) a 4 (forte).
export function rotuloGsm(nivel: number | undefined): string | null {
    return typeof nivel === "number" && nivel >= 0 && nivel <= 4
        ? ["Sem sinal", "Fraco", "Regular", "Bom", "Forte"][nivel]
        : null;
}

/**
 * Selos do status do rastreador (cards do Início e ficha do Mapa).
 * Cada selo: { chave, icone, rotulo, tom: ok|warn|danger|neutral }.
 */
export function montarSelos(
    online: boolean,
    lastSeen: string | undefined,
    status: DeviceStatus | undefined,
    satelites: number | undefined
): Selo[] {
    const selos: Selo[] = [
        {
            chave: "online",
            icone: online ? "online" : "offline",
            rotulo: online ? "Online" : `Offline · ${formatarHaQuanto(lastSeen)}`,
            tom: online ? "ok" : "danger",
        },
    ];

    if (!status) {
        return selos;
    }

    if (typeof status.acc === "boolean") {
        selos.push({
            chave: "acc",
            icone: "chave",
            rotulo: status.acc ? "Ignição ligada" : "Ignição desligada",
            tom: status.acc ? "warn" : "neutral",
        });
    }

    if (typeof status.externalPower === "boolean") {
        selos.push({
            chave: "power",
            icone: "energia",
            rotulo: status.externalPower ? "Alimentação OK" : "Sem alimentação",
            tom: status.externalPower ? "ok" : "danger",
        });
    }

    if (status.relayCut === true) {
        selos.push({ chave: "relay", icone: "bloqueio", rotulo: "Óleo/energia cortado", tom: "danger" });
    }

    // Bateria: com a leitura do STATUS# (volts/%), mostra ela; senão, o
    // nível 0-6 do heartbeat.
    const tensao = rotuloTensao(status.voltageLevel);

    if (typeof status.batteryPercent === "number") {
        selos.push({
            chave: "battery",
            icone: "bateria",
            rotulo: `Bateria ${status.batteryPercent}%`,
            tom: status.batteryPercent <= 20 ? "danger" : status.batteryPercent <= 40 ? "warn" : "ok",
        });
    } else if (tensao) {
        const nivel = status.voltageLevel ?? 6;

        selos.push({
            chave: "battery",
            icone: "bateria",
            rotulo: `Bateria: ${tensao}`,
            tom: nivel <= 2 ? "danger" : nivel <= 3 ? "warn" : "ok",
        });
    }

    const gsm = rotuloGsm(status.gsmLevel);

    if (gsm) {
        selos.push({
            chave: "gsm",
            icone: "sinal",
            rotulo: `GSM: ${gsm}`,
            tom: (status.gsmLevel ?? 4) <= 1 ? "warn" : "ok",
        });
    }

    if (typeof status.externalVoltage === "number") {
        selos.push({
            chave: "vehicle",
            icone: "veiculo",
            rotulo: `Veículo ${formatarVolts(status.externalVoltage)}`,
            tom: status.externalVoltage < 11.5 ? "warn" : "ok",
        });
    }

    if (typeof satelites === "number") {
        selos.push({
            chave: "sat",
            icone: "satelite",
            rotulo: `${satelites} satélites`,
            tom: satelites >= 4 ? "ok" : "warn",
        });
    }

    return selos;
}

// ------------------------------------------------------------------
// DETALHES DO APARELHO
// ------------------------------------------------------------------

const TEXTO_SINAL: Record<string, string> = {
    strong: "Forte",
    good: "Bom",
    normal: "Normal",
    medium: "Médio",
    weak: "Fraco",
    none: "Sem sinal",
};

function valorAlarme(config: ConfigAlarme | undefined, extra?: string): string | null {
    if (!config) {
        return null;
    }

    if (!config.ligado) {
        return "Desligado";
    }

    return ["Ligado", extra].filter(Boolean).join(" · ");
}

function modoAlarme(config: ConfigAlarme | undefined): string | undefined {
    if (!config?.ligado) {
        return undefined;
    }

    if (config.modoTexto) {
        return config.modoTexto;
    }

    if (typeof config.modo === "number") {
        return ["só GPRS", "SMS + GPRS", "GPRS + SMS + ligação", "todos"][config.modo];
    }

    return undefined;
}

/**
 * Detalhes do aparelho por seção ({ titulo, linhas: [{ rotulo, valor,
 * dica?, tom? }] }). Só entra o que o servidor já conhece.
 */
export function montarDetalhes(
    status: DeviceStatus | undefined,
    config: DeviceConfig | undefined
): { titulo: string; linhas: LinhaDetalhe[] }[] {
    const s: DeviceStatus = status ?? {};
    const c: DeviceConfig = config ?? {};

    const energia: LinhaDetalhe[] = [];

    if (typeof s.batteryVolts === "number") {
        const pct = s.batteryPercent ?? 100;

        energia.push({
            rotulo: "Bateria interna",
            valor: `${s.batteryPercent ?? "—"}% · ${formatarVolts(s.batteryVolts)}`,
            dica: s.batteryUpdatedAt ? `lida ${formatarHaQuanto(s.batteryUpdatedAt)}` : undefined,
            tom: pct <= 20 ? "danger" : pct <= 40 ? "warn" : "ok",
        });
    } else if (rotuloTensao(s.voltageLevel)) {
        energia.push({
            rotulo: "Bateria interna",
            valor: rotuloTensao(s.voltageLevel) as string,
            dica: `nível ${s.voltageLevel}/6`,
        });
    }

    if (typeof s.externalVoltage === "number") {
        energia.push({
            rotulo: "Bateria do veículo",
            valor: formatarVolts(s.externalVoltage),
            tom: s.externalVoltage < 11.5 ? "warn" : "ok",
        });
    }

    if (typeof s.externalPower === "boolean") {
        energia.push({
            rotulo: "Alimentação externa",
            valor: s.externalPower ? "Conectada" : "Desconectada",
            dica: !s.externalPower && s.batteryOnly ? 'o aparelho informa "só bateria"' : undefined,
            tom: s.externalPower ? "ok" : "danger",
        });
    }

    const sinal: LinhaDetalhe[] = [];

    const textoGsm =
        (s.gsmSignalText && (TEXTO_SINAL[s.gsmSignalText.toLowerCase()] ?? s.gsmSignalText)) ||
        s.gsmText ||
        rotuloGsm(s.gsmLevel);

    if (textoGsm) {
        sinal.push({
            rotulo: "Sinal do celular",
            valor: textoGsm,
            dica: typeof s.gsmSignal === "number" ? `CSQ ${s.gsmSignal}/31` : undefined,
        });
    }

    if (typeof s.acc === "boolean") {
        sinal.push({ rotulo: "Ignição (ACC)", valor: s.acc ? "Ligada" : "Desligada" });
    }

    if (typeof s.relayCut === "boolean" || c.rele) {
        const cortado = c.rele?.cortado ?? s.relayCut;

        sinal.push({
            rotulo: "Bloqueio (relé)",
            valor: cortado ? "Cortado" : "Normal",
            tom: cortado ? "danger" : "ok",
        });
    }

    const aparelho: LinhaDetalhe[] = [];

    if (c.timer) {
        aparelho.push({
            rotulo: "Envio do GPS",
            valor: `a cada ${c.timer.accOnSeg} s`,
            dica: c.timer.accOffSeg !== c.timer.accOnSeg ? `ignição desligada: ${c.timer.accOffSeg} s` : undefined,
            tom: c.timer.accOffSeg > 60 ? "warn" : undefined,
        });
    }

    const alarmes: [string, string | null, string | undefined, Tom | undefined][] = [
        ["Alarme de vibração", valorAlarme(c.vibracao), modoAlarme(c.vibracao), c.vibracao?.ligado === false ? "warn" : undefined],
        ["Alarme de corte de energia", valorAlarme(c.corteEnergia), modoAlarme(c.corteEnergia), undefined],
        ["Alarme de deslocamento", valorAlarme(c.deslocamento, c.deslocamento?.raioM ? `${c.deslocamento.raioM} m` : undefined), undefined, undefined],
        ["Alarme de velocidade", valorAlarme(c.excessoVelocidade, c.excessoVelocidade?.limiteKmh ? `${c.excessoVelocidade.limiteKmh} km/h` : undefined), undefined, undefined],
        ["Alarme de bateria baixa", valorAlarme(c.bateriaBaixa), modoAlarme(c.bateriaBaixa), undefined],
    ];

    for (const [rotulo, valor, dica, tom] of alarmes) {
        if (valor) {
            aparelho.push({ rotulo, valor, dica, tom });
        }
    }

    if (c.telefones) {
        const total = c.telefones.sos + c.telefones.center;

        aparelho.push({
            rotulo: "Telefones SOS / central",
            valor: total ? `${c.telefones.sos} / ${c.telefones.center}` : "Nenhum",
            dica: total ? undefined : "o aparelho não manda SMS nem liga",
        });
    }

    if (c.fusoSms) {
        aparelho.push({
            rotulo: "Fuso horário",
            valor: c.fusoSms.minutos === -180 ? "Brasília (GMT-3)" : c.fusoSms.texto,
        });
    }

    return [
        { titulo: "Energia", linhas: energia },
        { titulo: "Sinal e estado", linhas: sinal },
        { titulo: "Configuração do aparelho", linhas: aparelho },
    ].filter((secao) => secao.linhas.length > 0);
}

/** "Lida do aparelho há 3 h" (ou null se o servidor nunca leu). */
export function configLidaEm(config: DeviceConfig | undefined): string | null {
    return config?.lidoDoAparelhoEm ? `Lida do aparelho ${formatarHaQuanto(config.lidoDoAparelhoEm)}` : null;
}

// ------------------------------------------------------------------
// SITUAÇÃO E BATERIA (tabela do Início, lista e ficha do Mapa)
// ------------------------------------------------------------------

const VELOCIDADE_MOVIMENTO_KMH = 3;

/** O rastreador está andando? (servidor ou velocidade > 3 km/h) */
export function emMovimento(dados: DadosServidor | null | undefined): boolean {
    return Boolean(dados?.movement?.moving) || Number(dados?.gps?.velocidade || 0) > VELOCIDADE_MOVIMENTO_KMH;
}

/** { rotulo, tom } como na barra de informações do app. */
export function situacaoDe(dados: DadosServidor | null | undefined): { rotulo: string; tom: Tom } {
    if (!dados) return { rotulo: "Sem dados", tom: "neutral" };
    if (!dados.online) return { rotulo: "Offline", tom: "danger" };
    if (emMovimento(dados)) return { rotulo: "Em movimento", tom: "ok" };
    if (dados.deviceStatus?.acc === true) return { rotulo: "Ignição ligada", tom: "warn" };
    if (Number.isFinite(dados.gps?.latitude ?? NaN)) return { rotulo: "Parado", tom: "neutral" };

    return { rotulo: "Última posição", tom: "neutral" };
}

/** "78%" ou "Boa" (nível do heartbeat), com o tom; null se não houver. */
export function bateriaDe(status: DeviceStatus | undefined): { texto: string; tom: Tom } | null {
    if (typeof status?.batteryPercent === "number") {
        const pct = status.batteryPercent;

        return { texto: `${pct}%`, tom: pct <= 20 ? "danger" : pct <= 40 ? "warn" : "ok" };
    }

    const rotulo = rotuloTensao(status?.voltageLevel);

    if (!rotulo) return null;

    const nivel = status?.voltageLevel ?? 0;

    return { texto: rotulo, tom: nivel <= 2 ? "danger" : nivel <= 3 ? "warn" : "ok" };
}

// ------------------------------------------------------------------
// ALERTAS E ALARMES (eventAppearance do app)
// ------------------------------------------------------------------

export interface AparenciaEvento {
    icone: NomeIcone;
    cor: string;
    rotulo: string;
}

// Cores e rótulos de EVENT_APPEARANCE (src/utils/trackerEvents.ts);
// os ícones são os equivalentes em SVG.
const APARENCIA_EVENTO: Record<string, AparenciaEvento> = {
    SPEEDING: { icone: "velocidade", cor: "#E67E22", rotulo: "Velocidade" },
    IGNITION_FORBIDDEN: { icone: "chave", cor: "#D95C5C", rotulo: "Ignição" },
    OFFLINE: { icone: "offline", cor: "#7F8C8D", rotulo: "Sem comunicação" },
    ONLINE: { icone: "online", cor: "#27AE60", rotulo: "Comunicação" },
    POWER_CUT: { icone: "energia", cor: "#C0392B", rotulo: "Alimentação" },
    GEOFENCE_ENTER: { icone: "entrar", cor: "#2980B9", rotulo: "Cerca" },
    GEOFENCE_EXIT: { icone: "sair", cor: "#8E44AD", rotulo: "Cerca" },
    ALARM: { icone: "alertas", cor: "#D35400", rotulo: "Alarme" },
    DEVICE_CONFIG: { icone: "configuracoes", cor: "#E67E22", rotulo: "Configuração" },
    CLOCK_OFFSET: { icone: "relogio", cor: "#C0392B", rotulo: "Relógio" },
    COMMAND: { icone: "comandos", cor: "#2980B9", rotulo: "Comando" },
};

// Alarme com código que o servidor ainda não conhece (data.known = false).
const ALARME_DESCONHECIDO: AparenciaEvento = { icone: "info", cor: "#7F8C8D", rotulo: "Alarme desconhecido" };

const EVENTO_PADRAO: AparenciaEvento = { icone: "alertas", cor: "#7F8C8D", rotulo: "Evento" };

export function aparenciaEvento(evento: { type: string; data?: Record<string, unknown> | null }): AparenciaEvento {
    if (evento.type === "ALARM" && evento.data?.known === false) {
        return ALARME_DESCONHECIDO;
    }

    return APARENCIA_EVENTO[evento.type] ?? EVENTO_PADRAO;
}

// ------------------------------------------------------------------
// ROTAS (src/screens/History/format.ts do app)
// ------------------------------------------------------------------

/** 1.234 -> "1,23 km" */
export function formatarKm(km: number): string {
    return `${(Number(km) || 0).toFixed(2).replace(".", ",")} km`;
}

/** "1h 05m", "12m 30s", "40s" (ou "—"). */
export function formatarDuracao(inicio?: string | null, fim?: string | null): string {
    const a = inicio ? new Date(inicio).getTime() : NaN;
    const b = fim ? new Date(fim).getTime() : a;

    if (!Number.isFinite(a) || !Number.isFinite(b)) {
        return "—";
    }

    const segundos = Math.floor(Math.max(0, b - a) / 1000);
    const horas = Math.floor(segundos / 3600);
    const minutos = Math.floor((segundos % 3600) / 60);

    if (horas > 0) return `${horas}h ${String(minutos).padStart(2, "0")}m`;
    if (minutos > 0) return `${minutos}m ${String(segundos % 60).padStart(2, "0")}s`;

    return `${segundos}s`;
}
