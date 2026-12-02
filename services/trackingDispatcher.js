import { consultarGuia } from './servientrega.js';
import { consultarGuiaAldia } from './aldia.js';
import { consultarGuiaSolex } from './solex.js';
import { consultarGuiaCoordinadora } from './coordinadora.js';
import { consultarGuiaEnvia } from './envia.js';
import { consultarGuiaRapidoOchoa } from './rapidoochoa.js';
import { consultarGuiaTCC } from './tcc.js';
import { consultarGuiaVeloenvios } from './veloenvios.js';
import { consultarGuiaTransprensa } from './transprensa.js';
import { consultarGuiaHaceb } from './haceb.js';
import { consultarGuiaMabe } from './mabe.js';

export const TRANSPORTADORAS_VALIDAS = [
    'servientrega', 'aldia', 'solexapp', 'coordinadora', 'envia',
    'rapidoochoa', 'tcc', 'veloenvios', 'transprensa', 'haceb', 'mabe'
];

// ─── Helper: despachar consulta según transportadora ──────────────────────────
export async function consultarPorTransportadora(guia, transportadora) {
    switch (transportadora) {
        case 'servientrega': return consultarGuia(guia);
        case 'aldia':        return consultarGuiaAldia(guia);
        case 'solexapp':     return consultarGuiaSolex(guia);
        case 'coordinadora': return consultarGuiaCoordinadora(guia);
        case 'envia':        return consultarGuiaEnvia(guia);
        case 'rapidoochoa':  return consultarGuiaRapidoOchoa(guia);
        case 'tcc':          return consultarGuiaTCC(guia);
        case 'veloenvios':   return consultarGuiaVeloenvios(guia);
        case 'transprensa':  return consultarGuiaTransprensa(guia);
        case 'haceb':        return consultarGuiaHaceb(guia);
        case 'mabe':         return consultarGuiaMabe(guia);
        default:             return null;
    }
}

// ─── Grupos de transportadoras (HTTP puro vs. navegador headless) ─────────────
export const HTTP_CARRIERS = new Set(['servientrega', 'envia', 'aldia', 'solexapp']);
export const BROWSER_CARRIERS = new Set([
    'coordinadora', 'tcc', 'rapidoochoa', 'veloenvios', 'haceb', 'mabe', 'transprensa'
]);

// [palabra clave normalizada, clave de transportadora]
const CARRIER_KEYWORDS = [
    ['coordinadora', 'coordinadora'],
    ['servientrega', 'servientrega'],
    ['envia', 'envia'],
    ['solexapp', 'solexapp'],
    ['solex', 'solexapp'],
    ['exxe', 'solexapp'], // temporal hasta tener exxe.js
    ['rapidoochoa', 'rapidoochoa'],
    ['veloenvios', 'veloenvios'],
    ['tcc', 'tcc'],
    ['haceb', 'haceb'],
    ['aldia', 'aldia'],
    ['mabe', 'mabe'],
    ['transprensa', 'transprensa'],
];

function normalizeKey(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');
}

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

export function carrierGroup(key) {
    if (HTTP_CARRIERS.has(key)) return 'http';
    if (BROWSER_CARRIERS.has(key)) return 'browser';
    return null;
}
