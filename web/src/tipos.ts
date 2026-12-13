// web/src/tipos.ts
//
// Formato dos dados que o painel recebe do servidor. Os de /api/* são
// os mesmos que o app consome (src/types/Tracker.ts do CAVA-Tracker-j16);
// só os campos que o painel usa estão descritos.

/** Item da lista do usuário (/web/api/rastreadores). */
export interface Rastreador {
    id: string;
    nome: string;
    imei: string;
    imeiExibicao: string;
}

export interface Gps {
    latitude: number;
    longitude: number;
    velocidade?: number;
    curso?: number;
    satelites?: number;
    dataUTC?: string;
}

export interface DeviceStatus {
    acc?: boolean;
    externalPower?: boolean;
    relayCut?: boolean;
    batteryOnly?: boolean;
    voltageLevel?: number;
    voltageText?: string;
    gsmLevel?: number;
    gsmText?: string;
    gsmSignal?: number;
    gsmSignalText?: string;
    batteryVolts?: number;
    batteryPercent?: number;
    batteryUpdatedAt?: string;
    externalVoltage?: number;
}

export interface ConfigAlarme {
    ligado: boolean;
    modo?: number;
    modoTexto?: string;
    raioM?: number;
    limiteKmh?: number;
    tempoSeg?: number;
    deteccaoSeg?: number;
}

export interface DeviceConfig {
    lidoDoAparelhoEm?: string;
    timer?: { accOnSeg: number; accOffSeg: number };
    hbt?: { accOnSeg: number; accOffMin: number };
    hbtParam?: { valor: number; unidade?: string };
    vibracao?: ConfigAlarme;
    corteEnergia?: ConfigAlarme;
    bateriaBaixa?: ConfigAlarme;
    deslocamento?: ConfigAlarme;
    excessoVelocidade?: ConfigAlarme;
    rele?: { cortado: boolean };
    telefones?: { sos: number; center: number };
    fusoSms?: { minutos: number; texto: string };
    fusoLogin?: { texto: string };
    chip?: { iccid: string };
    status?: { modoEnergia: string | null };
    sonoDesconecta?: boolean;
    servidor?: { endereco: string; porta: number };
}

/** O que o servidor sabe de um IMEI (/api/trackers, /api/tracker/:imei). */
export interface DadosServidor {
    imei: string;
    online: boolean;
    lastSeen?: string;
    gps?: Gps;
    deviceStatus?: DeviceStatus;
    deviceConfig?: DeviceConfig;
    movement?: { moving?: boolean; routeId?: string };
    lbs?: { mcc: number; mnc: number; lac: number; cellId: number };
    comandosNaFila?: number;
}

/** /web/api/config */
export interface ConfigPainel {
    mapTilerKey?: string;
}

export interface ParametroComando {
    nome: string;
    rotulo: string;
    min: number;
    max: number;
    padrao: number;
    ajuda?: string;
}

/** Item do catálogo de comandos (/api/comandos, /admin/api/comandos). */
export interface DefinicaoComando {
    id: string;
    titulo: string;
    texto?: string;
    descricao?: string;
    grupo: "consulta" | "configuracao" | "controle";
    perigoso?: boolean;
    parametros: ParametroComando[];
}

export type StatusComando = "PENDENTE" | "ENVIADO" | "RESPONDIDO" | "SEM_RESPOSTA" | "EXPIRADO" | "CANCELADO";

export interface Comando {
    id: string;
    titulo: string;
    texto: string;
    status: StatusComando;
    resposta?: string;
    criadoEm: string;
    solicitante?: string;
    origem?: string;
}

export type Tom = "ok" | "warn" | "danger" | "neutral" | "info";
