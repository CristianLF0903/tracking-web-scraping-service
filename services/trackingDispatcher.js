import { consultarGuia } from './servientrega.js';
import { consultarGuiaAldia } from './aldia.js';
import { consultarGuiaExxe } from './exxe.js';
import { consultarGuiaCoordinadora } from './coordinadora.js';
import { consultarGuiaEnvia } from './envia.js';
import { consultarGuiaRapidoOchoa } from './rapidoochoa.js';
import { consultarGuiaTCC } from './tcc.js';
import { consultarGuiaVeloenvios } from './veloenvios.js';
import { consultarGuiaTransprensa } from './transprensa.js';
import { consultarGuiaHaceb } from './haceb.js';
import { consultarGuiaMabe } from './mabe.js';
import { consultarGuiaInterRapidisimo } from './interrapidisimo.js';
import { getCarrierDictionary, resolveCarrierFromUrl, carrierKey as normalizeKey } from '../lib/carriers.js';

export const TRANSPORTADORAS_VALIDAS = [
    'servientrega', 'aldia', 'exxe', 'coordinadora', 'envia',
    'rapidoochoa', 'tcc', 'veloenvios', 'transprensa', 'haceb', 'mabe', 'interrapidisimo'
];

// Claves legadas aceptadas por la API externa -> clave vigente.
export const CARRIER_ALIASES = { solexapp: 'exxe' };

export const aliasTransportadora = (t) => CARRIER_ALIASES[t] || t;

// Transportadoras que no funcionan en Vercel: transprensa necesita Camoufox y el
// ALTCHA de Inter Rapidísimo rechaza las IP de Vercel (403 "Denied by access rules").
export const UNSUPPORTED_ON_VERCEL = new Set(['transprensa', 'interrapidisimo']);

export function isUnsupportedOnVercel(key, env = process.env) {
    return env.VERCEL === '1' && UNSUPPORTED_ON_VERCEL.has(key);
}

// Transportadoras deshabilitadas en todos los entornos. Aldía exige captcha
// (Cloudflare Turnstile) en su API de rastreo; pendiente API oficial.
export const DISABLED_CARRIERS = new Set(['aldia']);

// ─── Helper: despachar consulta según transportadora ──────────────────────────
export async function consultarPorTransportadora(guia, transportadora, opts = {}) {
    transportadora = aliasTransportadora(transportadora);
    // Evita lanzar el navegador (y esperar el timeout) en Vercel
    if (isUnsupportedOnVercel(transportadora)) return null;
    if (DISABLED_CARRIERS.has(transportadora)) return null;
    switch (transportadora) {
        case 'servientrega': return consultarGuia(guia);
        case 'aldia':        return consultarGuiaAldia(guia);
        case 'exxe':         return consultarGuiaExxe(guia);
        case 'coordinadora': return consultarGuiaCoordinadora(guia);
        case 'envia':        return consultarGuiaEnvia(guia);
        case 'rapidoochoa':  return consultarGuiaRapidoOchoa(guia);
        case 'tcc':          return consultarGuiaTCC(guia, opts);
        case 'veloenvios':   return consultarGuiaVeloenvios(guia);
        case 'transprensa':  return consultarGuiaTransprensa(guia);
        case 'haceb':        return consultarGuiaHaceb(guia);
        case 'mabe':         return consultarGuiaMabe(guia);
        case 'interrapidisimo': return consultarGuiaInterRapidisimo(guia);
        default:             return null;
    }
}

// ─── Grupos de transportadoras (HTTP puro vs. navegador headless) ─────────────
export const HTTP_CARRIERS = new Set(['servientrega', 'envia', 'aldia', 'exxe']);
export const BROWSER_CARRIERS = new Set([
    'coordinadora', 'tcc', 'rapidoochoa', 'veloenvios', 'haceb', 'mabe', 'transprensa', 'interrapidisimo'
]);

// [palabra clave normalizada, clave de transportadora]
const CARRIER_KEYWORDS = [
    ['coordinadora', 'coordinadora'],
    ['servientrega', 'servientrega'],
    ['envia', 'envia'],
    ['exxe', 'exxe'],
    ['solexapp', 'exxe'],
    ['solex', 'exxe'],
    ['rapidoochoa', 'rapidoochoa'],
    ['veloenvios', 'veloenvios'],
    ['tcc', 'tcc'],
    ['haceb', 'haceb'],
    ['aldia', 'aldia'],
    ['mabe', 'mabe'],
    ['transprensa', 'transprensa'],
    // No se agrega 'inter': como subcadena chocaría con 'internacional', etc.
    ['interrapidisimo', 'interrapidisimo'],
];

function matchKeyword(normalized) {
    if (!normalized) return null;
    for (const [keyword, key] of CARRIER_KEYWORDS) {
        if (normalized === keyword) return key;
    }
    for (const [keyword, key] of CARRIER_KEYWORDS) {
        if (normalized.includes(keyword)) return key;
    }
    return null;
}

export function resolveCarrierKey(trackingCompany, trackingUrl) {
    const fromCompany = matchKeyword(normalizeKey(trackingCompany));
    if (fromCompany) return fromCompany;
    if (!trackingUrl) return null;
    try {
        const host = new URL(String(trackingUrl)).hostname;
        return matchKeyword(normalizeKey(host));
    } catch {
        return null;
    }
}

// Prefiere el diccionario (BD): 1) por URL, 2) por nombre, 3) palabras clave.
export async function resolveScraperKey(trackingCompany, trackingUrl) {
    try {
        const byUrl = await resolveCarrierFromUrl(trackingUrl);
        // Coincidencia en el diccionario es definitiva: scraperKey null => sin scraper (no usar palabras clave).
        if (byUrl) return byUrl.scraperKey || null;
        const norm = normalizeKey(trackingCompany);
        if (norm) {
            const dict = await getCarrierDictionary();
            const byName = dict.find((c) => normalizeKey(c.name) === norm);
            if (byName) return byName.scraperKey || null;
        }
    } catch (err) {
        console.warn(`resolveScraperKey: ${err.message}`);
    }
    return resolveCarrierKey(trackingCompany, trackingUrl);
}

export function carrierGroup(key) {
    if (DISABLED_CARRIERS.has(key)) return null;
    if (HTTP_CARRIERS.has(key)) return 'http';
    if (BROWSER_CARRIERS.has(key)) return 'browser';
    return null;
}
