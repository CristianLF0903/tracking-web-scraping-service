import mongoose from 'mongoose';
import Carrier from '../models/Carrier.js';

// [dominio, nombre, scraperKey]
const DEFAULT_CARRIER_ROWS = [
    ['coordinadora.com', 'Coordinadora', 'coordinadora'],
    ['servientrega.com', 'Servientrega', 'servientrega'],
    ['envia.co', 'Envia', 'envia'],
    ['interrapidisimo.com', 'Inter Rapidísimo', 'interrapidisimo'],
    ['solexapp.exxe.com.co', 'Exxe', 'exxe'],
    ['rapidoochoa.tmsolutions.com.co', 'Rapido Ochoa', 'rapidoochoa'],
    ['servicioserp.com', 'Veloenvios', 'veloenvios'],
    ['veloenvios.com', 'Veloenvios', 'veloenvios'],
    ['tcc.com.co', 'TCC', 'tcc'],
    ['glecolombia.com', 'TCC', 'tcc'],
    ['hacebcasamatriz.dispatchtrack.com', 'Haceb', 'haceb'],
    ['aldialogistica.com', 'Aldia', 'aldia'],
    ['mabempresa.com', 'Mabe', 'mabe'],
    ['transprensa.com', 'Transprensa', 'transprensa'],
    ['transcargamundial.co', 'Transcarga', null],
];

const GENERIC_SLDS = new Set(['com', 'net', 'org', 'gov', 'edu', 'co']);

/**
 * Host de una URL (tolera falta de protocolo), minúsculas y sin "www.".
 */
function hostOf(urlOrHost) {
    if (!urlOrHost) return '';
    let raw = String(urlOrHost).trim();
    if (!raw) return '';
    if (!raw.includes('://')) raw = `http://${raw}`;
    try {
        let host = new URL(raw).hostname.toLowerCase();
        if (host.startsWith('www.')) host = host.slice(4);
        return host;
    } catch {
        return '';
    }
}

/**
 * Clave de diccionario: host sin "www." ni TLD.
 * 'solexapp.exxe.com.co' -> 'solexapp.exxe'; 'envia.co' -> 'envia'.
 */
export function domainKey(urlOrHost) {
    const host = hostOf(urlOrHost);
    if (!host) return '';
    const labels = host.split('.');
    if (labels.length < 2) return host;
    const last = labels[labels.length - 1];
    const prev = labels[labels.length - 2];
    let strip = 1;
    if (labels.length >= 3 && last.length === 2 && GENERIC_SLDS.has(prev)) strip = 2;
    return labels.slice(0, labels.length - strip).join('.');
}

export const DEFAULT_CARRIERS = DEFAULT_CARRIER_ROWS.map(([domain, name, scraperKey]) => ({
    key: domainKey(domain),
    domain,
    name,
    scraperKey,
    active: true,
}));

const CACHE_TTL_MS = () => {
    const n = Number(process.env.CARRIERS_CACHE_TTL_MS);
    return Number.isFinite(n) && n >= 0 ? n : 300000;
};

let cache = { at: 0, list: null };
let warned = false;

export function clearCarrierCache() {
    cache = { at: 0, list: null };
}

/**
 * Diccionario de transportadoras activas (BD con caché en memoria; fallback a DEFAULT_CARRIERS).
 */
export async function getCarrierDictionary() {
    if (cache.list && Date.now() - cache.at < CACHE_TTL_MS()) return cache.list;
    try {
        if (mongoose.connection.readyState !== 1) throw new Error('MongoDB no conectado');
        const docs = await Carrier.find({ active: true }).lean();
        if (!docs.length) {
            // BD conectada pero vacía: cachea los valores por defecto para no consultar en cada llamada.
            cache = { at: Date.now(), list: DEFAULT_CARRIERS };
            if (!warned) {
                warned = true;
                console.warn('Diccionario de transportadoras: usando valores por defecto (colección carriers vacía).');
            }
            return DEFAULT_CARRIERS;
        }
        cache = { at: Date.now(), list: docs };
        return docs;
    } catch (err) {
        if (!warned) {
            warned = true;
            console.warn(`Diccionario de transportadoras: usando valores por defecto (${err.message}).`);
        }
        return DEFAULT_CARRIERS;
    }
}

/**
 * Busca por clave completa y luego quitando etiquetas iniciales
 * ('tracking.coordinadora' -> 'coordinadora').
 */
export function lookupByKey(dictionary, key) {
    if (!key) return null;
    const byKey = new Map(dictionary.map((c) => [String(c.key).toLowerCase(), c]));
    const labels = key.split('.');
    for (let i = 0; i < labels.length; i++) {
        const hit = byKey.get(labels.slice(i).join('.'));
        if (hit) return hit;
    }
    return null;
}

export async function resolveCarrierFromUrl(url) {
    const key = domainKey(url);
    if (!key) return null;
    const hit = lookupByKey(await getCarrierDictionary(), key);
    if (!hit) return null;
    return { key: hit.key, name: hit.name, scraperKey: hit.scraperKey || null };
}

export function extractDomain(url) {
    if (!url) return '';
    try {
        let clean = String(url).trim();
        if (clean.includes('://')) {
            clean = clean.split('://')[1];
        }
        let domain = clean.split('/')[0].toLowerCase();
        if (domain.startsWith('www.')) {
            domain = domain.slice(4);
        }
        return domain;
    } catch {
        return '';
    }
}

export async function getTrackingCompany(trackingUrl) {
    const carrier = await resolveCarrierFromUrl(trackingUrl);
    return carrier ? carrier.name : null;
}

export function normalizeName(str) {
    if (!str) return '';
    const trimmed = String(str).trim();
    if (!trimmed) return '';
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

export function toTitleCase(str) {
    if (!str) return '';
    return String(str)
        .trim()
        .toLowerCase()
        .replace(/\b\w/g, (char) => char.toUpperCase());
}

/**
 * Clave comparable: minúsculas, sin tildes ni caracteres no alfanuméricos.
 */
export function carrierKey(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');
}

/**
 * Nombre canónico de transportadora según diccionario (puro/síncrono).
 * Sin coincidencia: Title Case unicode.
 */
export function canonicalCarrierName(name, dictionary) {
    const trimmed = String(name ?? '').trim();
    if (!trimmed) return '';
    const map = new Map();
    for (const c of dictionary || []) {
        if (!c?.name) continue;
        const kn = carrierKey(c.name);
        const kk = carrierKey(c.key);
        if (kn) map.set(kn, c.name);
        if (kk) map.set(kk, c.name);
    }
    const hit = map.get(carrierKey(trimmed));
    if (hit) return hit;
    return trimmed
        .toLowerCase()
        .replace(/(^|[\s\-\/])(\p{L})/gu, (m, p, l) => p + l.toUpperCase());
}

export async function normalizeCarrierName(name) {
    return canonicalCarrierName(name, await getCarrierDictionary());
}

export function normalizePhone(phone) {
    if (!phone) return '';
    let digits = String(phone).replace(/\D/g, '');
    if (digits.startsWith('57') && digits.length > 10) {
        digits = digits.slice(2);
    }
    return digits;
}

export function normalizeShopifyId(rawId) {
    if (rawId == null) return '';
    const str = String(rawId).trim();
    if (!str) return '';
    if (str.includes('/')) {
        return str.split('/').pop().trim();
    }
    return str;
}
