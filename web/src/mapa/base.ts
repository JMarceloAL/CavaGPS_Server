// web/src/mapa/base.ts
//
// O que as telas com mapa (Mapa, Histórico) compartilham: MapLibre com o
// worker do build, o estilo (MapTiler com MAPTILER_KEY, senão
// OpenStreetMap), o tema claro/escuro e a cor da linha.
//
// Só é importado pelas telas carregadas sob demanda (React.lazy), então
// o MapLibre (~1 MB) não entra no carregamento inicial do painel.

import * as maplibregl from "maplibre-gl";
import type { StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import urlDoWorker from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { lerEstado } from "../estado";
import type { Gps } from "../tipos";

// O worker do MapLibre vira um arquivo do build (public/assets/).
maplibregl.setWorkerUrl(urlDoWorker);

export { maplibregl };

export type Ponto = [number, number];

export const ZOOM_RASTREADOR = 16;

// Centro do Brasil, antes de haver o que mostrar.
export const CENTRO_INICIAL: Ponto = [-47.93, -15.78];

const TEMAS_ESCUROS = new Set(["dark", "cyberpunk"]);

export function temaEscuro() {
    return TEMAS_ESCUROS.has(document.documentElement.dataset.tema || "");
}

export function corPrimaria() {
    return getComputedStyle(document.documentElement).getPropertyValue("--primary").trim() || "#56AC00";
}

export function temPosicao(gps: Partial<Gps> | null | undefined): gps is Gps {
    return Boolean(gps) && Number.isFinite(gps!.latitude) && Number.isFinite(gps!.longitude);
}

export function distanciaM(a: Ponto, b: Ponto) {
    const raio = 6371000;
    const rad = Math.PI / 180;
    const dLat = (b[1] - a[1]) * rad;
    const dLng = (b[0] - a[0]) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;

    return 2 * raio * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * Círculo de `raioM` metros em volta do ponto, como polígono GeoJSON
 * (cercas virtuais). Porte de circlePolygon (src/utils/geo.ts do app).
 */
export function circuloGeo(centro: Ponto, raioM: number, passos = 64) {
    const raioTerra = 6371000;
    const latRad = (centro[1] * Math.PI) / 180;
    const pontos: Ponto[] = [];

    for (let i = 0; i <= passos; i++) {
        const angulo = (i / passos) * 2 * Math.PI;
        const dLat = (raioM * Math.cos(angulo)) / raioTerra;
        const dLng = (raioM * Math.sin(angulo)) / (raioTerra * Math.cos(latRad));

        pontos.push([centro[0] + (dLng * 180) / Math.PI, centro[1] + (dLat * 180) / Math.PI]);
    }

    return { type: "Polygon" as const, coordinates: [pontos] };
}

export function estiloDoMapa(): string | StyleSpecification {
    const chave = lerEstado().config?.mapTilerKey;

    if (chave) {
        const nome = temaEscuro() ? "streets-v2-dark" : "streets-v2";

        return `https://api.maptiler.com/maps/${nome}/style.json?key=${encodeURIComponent(chave)}`;
    }

    return {
        version: 8,
        sources: {
            osm: {
                type: "raster",
                tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
                tileSize: 256,
                maxzoom: 19,
                attribution: "© OpenStreetMap",
            },
        },
        layers: [{ id: "osm", type: "raster", source: "osm" }],
    };
}

/**
 * Cria o mapa no elemento, com os controles de zoom e as classes de
 * tema (OSM no tema escuro é invertido por CSS). `aoMudarTema` roda a
 * cada troca de tema, depois que o novo estilo carregou (as camadas
 * próprias precisam ser recriadas). Devolve o mapa e a limpeza.
 */
export function criarMapa(elemento: HTMLElement, aoMudarTema?: (mapa: maplibregl.Map) => void) {
    elemento.classList.toggle("sem-chave", !lerEstado().config?.mapTilerKey);
    elemento.classList.toggle("escuro", temaEscuro());

    const mapa = new maplibregl.Map({
        container: elemento,
        style: estiloDoMapa(),
        center: CENTRO_INICIAL,
        zoom: 4,
        attributionControl: { compact: true },
    });

    mapa.addControl(new maplibregl.NavigationControl({ showCompass: true }), "bottom-right");

    mapa.on("error", (evento) => {
        console.warn("[mapa]", evento?.error?.message || evento);
    });

    function trocarTema() {
        elemento.classList.toggle("escuro", temaEscuro());
        mapa.setStyle(estiloDoMapa());
        mapa.once("style.load", () => aoMudarTema?.(mapa));
    }

    window.addEventListener("cc-tema", trocarTema);

    return {
        mapa,
        destruir() {
            window.removeEventListener("cc-tema", trocarTema);
            mapa.remove();
        },
    };
}
