import axios from 'axios';

const DEFAULT_API_URL = 'https://solexapp.exxe.com.co/Solexapi/api';
const TIMEOUT_MS = 20000;
const TOKEN_MARGIN_MS = 60 * 1000;
const DEFAULT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

export const EXXE_TRACKING_BASE = 'https://solexapp.exxe.com.co/SolexRC/g?Numero=';

export function buildExxeTrackingUrl(guia) {
    return `${EXXE_TRACKING_BASE}${guia}`;
}

function apiUrl() {
    return (process.env.EXXE_API_URL || DEFAULT_API_URL).replace(/\/+$/, '');
}

// ─── Token (cache en memoria + login deduplicado) ─────────────────────────────
let tokenCache = { token: null, expMs: 0 };
let pendingLogin = null;

// Lee el claim `exp` (segundos) del JWT; si no se puede decodificar asume 12h
function decodeExpMs(jwt) {
    try {
        const payload = String(jwt).split('.')[1];
        const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (Number.isFinite(Number(json.exp))) return Number(json.exp) * 1000;
    } catch {
        // se usa el TTL por defecto
    }
    return Date.now() + DEFAULT_TOKEN_TTL_MS;
}

async function login() {
    const username = process.env.EXXE_USERNAME;
    const password = process.env.EXXE_PASSWORD;
    if (!username || !password) {
        throw new Error('Faltan credenciales de Exxe: define EXXE_USERNAME y EXXE_PASSWORD.');
    }
    const { data } = await axios.post(
        `${apiUrl()}/Login`,
        { Username: username, Password: password },
        { timeout: TIMEOUT_MS }
    );
    const token = data?.Access_token;
    if (!token) throw new Error('Login Exxe sin Access_token en la respuesta.');
    tokenCache = { token, expMs: decodeExpMs(token) };
    return token;
}

async function getToken() {
    if (tokenCache.token && tokenCache.expMs - TOKEN_MARGIN_MS > Date.now()) {
        return tokenCache.token;
    }
    if (!pendingLogin) {
        pendingLogin = login().finally(() => {
            pendingLogin = null;
        });
    }
    return pendingLogin;
}

/**
 * Consulta el tracking de Exxe por guía o factura. Retorna el JSON crudo si existe, o null.
 * Los errores de red/HTTP se propagan: el llamador decide.
 */
export async function getExxeShipment(documento) {
    const url = `${apiUrl()}/shipment/getTracking/${encodeURIComponent(String(documento))}`;

    const request = async () => {
        const token = await getToken();
        return axios.get(url, {
            headers: { Authorization: `Bearer ${token}` },
            timeout: TIMEOUT_MS,
        });
    };

    let response;
    try {
        response = await request();
    } catch (error) {
        if (error.response?.status !== 401) throw error;
        // Token vencido/revocado: limpiar caché, re-login y reintentar una vez
        tokenCache = { token: null, expMs: 0 };
        response = await request();
    }

    const json = response.data;
    if (json && json.Code === 0 && json.DeliveryNumber && json.ShipFromID != null) return json;
    return null;
}

// ─── Funciones puras ──────────────────────────────────────────────────────────
export function normalizarEstado(status) {
    const e = String(status || '').toUpperCase().trim();
    if (!e) return 'En camino';
    if (e === 'EN PREDESPACHO' || e === 'GUIA CREADA') return 'Enviado';
    if (e === 'ENTREGA EXXE') return 'Entregado';
    if (e.includes('NOVEDAD') || e.includes('DEVOLUCION') || e.includes('DEVUELT') || e.includes('CANCEL')) {
        return 'Novedad';
    }
    return 'En camino';
}

// Exxe entrega fechas en hora local de Colombia sin zona horaria
export function parseExxeDate(s) {
    if (!s) return null;
    const str = String(s).trim();
    if (!str || str.startsWith('0001')) return null;
    const hasTz = /(Z|[+-]\d{2}:?\d{2})$/i.test(str);
    const d = new Date(hasTz ? str : `${str}-05:00`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function parseExxeTracking(json) {
    const events = Array.isArray(json?.StatusDelivery)
        ? json.StatusDelivery.filter((e) => e && parseExxeDate(e.StatusDate))
        : [];
    if (events.length === 0) return null;

    const ts = (e) => new Date(parseExxeDate(e.StatusDate)).getTime();
    const sorted = [...events].sort((a, b) => ts(b) - ts(a));
    const latest = sorted[0];
    const earliest = sorted[sorted.length - 1];
    const created = [...sorted].reverse().find(
        (e) => String(e.Status || '').toUpperCase().trim() === 'GUIA CREADA'
    );

    const estadoActual = normalizarEstado(latest.Status);
    const fechaActualizacion = parseExxeDate(latest.StatusDate);

    return {
        estadoActual,
        estadoOriginal: String(latest.Status || '').trim(),
        fechaActualizacion,
        fechaEnvio: parseExxeDate((created || earliest).StatusDate),
        fechaEntrega:
            estadoActual === 'Entregado'
                ? parseExxeDate(json.DeliveryDate) || fechaActualizacion
                : null,
        descripcion: String(latest.Description || '').trim(),
        guia: json.DeliveryNumber,
        factura: json.ReferenceDocument || null,
    };
}

export async function consultarGuiaExxe(numeroGuia) {
    try {
        const json = await getExxeShipment(numeroGuia);
        return parseExxeTracking(json);
    } catch (error) {
        console.error(`Error consultando Exxe guía ${numeroGuia}:`, error.message);
        return null;
    }
}

const normalizarFactura = (v) => String(v).replace(/\s+/g, ' ').trim().toUpperCase();

/**
 * Busca la guía de Exxe a partir del número de factura. Los errores se propagan.
 */
export async function buscarGuiaPorFactura(invoiceNumber) {
    const invoice = String(invoiceNumber ?? '').trim();
    if (!invoice || invoice === 'Sin facturar') return null;

    const json = await getExxeShipment(invoice);
    if (!json) return null;

    // Defensivo: la referencia devuelta debe coincidir con la factura consultada
    if (json.ReferenceDocument && normalizarFactura(json.ReferenceDocument) !== normalizarFactura(invoice)) {
        return null;
    }

    const guia = String(json.DeliveryNumber);
    return {
        guia,
        trackingUrl: buildExxeTrackingUrl(guia),
        tracking: parseExxeTracking(json),
    };
}
