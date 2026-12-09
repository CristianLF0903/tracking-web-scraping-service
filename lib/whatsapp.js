import axios from 'axios';
import mongoose from 'mongoose';
import WhatsappTemplate from '../models/WhatsappTemplate.js';
import { normalizePhone } from './carriers.js';

const FOUR_PARAMS = ['customer_name', 'order_name', 'tracking_number', 'tracking_url'];

export const DEFAULT_TEMPLATES = {
    paid: {
        name: 'pedido_pagado',
        language: 'es',
        params: ['customer_name', 'order_name'],
        enabled: true,
    },
    invoice: {
        name: 'preparando_pedido',
        language: 'en',
        params: ['customer_name', 'order_name'],
        enabled: true,
    },
    shipped: {
        name: 'pedido_enviado',
        language: 'es_CO',
        params: ['customer_name', 'order_name', 'tracking_number', 'company', 'tracking_url'],
        enabled: true,
    },
    in_transit: { name: 'pedido_en_camino', language: 'en', params: [...FOUR_PARAMS], enabled: true },
    novelty: {
        name: 'pedido_novedad',
        language: 'es_CO',
        params: ['customer_name', 'order_name', 'tracking_number', 'company'],
        enabled: true,
    },
    novelty_resolved: {
        name: 'pedido_novedad_resuelta',
        language: 'es',
        params: ['customer_name', 'order_name', 'tracking_number', 'company', 'tracking_url'],
        enabled: true,
    },
    delivered: {
        name: 'pedido_entregado',
        language: 'es_CO',
        params: ['customer_name', 'order_name'],
        enabled: true,
    },
};

const CACHE_TTL_MS = () => {
    const n = Number(process.env.WHATSAPP_TEMPLATES_CACHE_TTL_MS);
    return Number.isFinite(n) && n >= 0 ? n : 300000;
};

let cache = { at: 0, map: null };
let warned = false;

export function clearTemplateCache() {
    cache = { at: 0, map: null };
}

/**
 * Plantillas por trigger: BD (con caché) sobre valores por defecto.
 * Sin BD o con error devuelve los defaults (los errores no se cachean).
 */
export async function getTemplateConfig() {
    if (cache.map && Date.now() - cache.at < CACHE_TTL_MS()) return cache.map;
    try {
        if (mongoose.connection.readyState !== 1) throw new Error('MongoDB no conectado');
        const docs = await WhatsappTemplate.find({}).lean();
        const map = { ...DEFAULT_TEMPLATES };
        for (const d of docs) {
            map[d.key] = {
                name: d.name,
                language: d.language,
                params: d.params || [],
                enabled: !!d.enabled,
            };
        }
        cache = { at: Date.now(), map };
        return map;
    } catch (err) {
        if (!warned) {
            warned = true;
            console.warn(`Plantillas WhatsApp: usando valores por defecto (${err.message}).`);
        }
        return { ...DEFAULT_TEMPLATES };
    }
}

/**
 * Valores disponibles para los parámetros de la plantilla.
 */
export function buildValues(order, fulfillment) {
    const first = order?.customer?.firstName || '';
    const last = order?.customer?.lastName || '';
    const full = `${first} ${last}`.trim();
    return {
        customer_name: full || order?.customer?.name || '',
        order_name: String(order?.orderNumber ?? '').replace(/^#/, ''),
        tracking_number: String(fulfillment?.trackingNumber ?? '').replace(/'/g, ''),
        company: fulfillment?.trackingCompany || '',
        tracking_url:
            process.env.WHATSAPP_TRACKING_URL || 'https://madecentro.com/pages/seguimiento-de-pedido',
    };
}

/**
 * Celular colombiano: 10 dígitos que empiezan por 3.
 */
export function isValidPhone(p) {
    return /^3\d{9}$/.test(normalizePhone(p));
}

export function buildTemplatePayload({ to, tpl, values }) {
    const template = { name: tpl.name, language: { code: tpl.language } };
    const parameters = (tpl.params || []).map((p) => ({
        type: 'text',
        text: String(values[p] ?? ''),
        parameter_name: p,
    }));
    if ((tpl.params || []).length) {
        template.components = [{ type: 'body', parameters }];
    }
    return {
        messaging_product: 'whatsapp',
        to: `57${normalizePhone(to)}`,
        type: 'template',
        template,
    };
}

/**
 * Nombres de parámetros de la plantilla sin valor.
 */
export function missingParams(tpl, values) {
    return (tpl?.params || []).filter((p) => {
        const v = values?.[p];
        return v === undefined || v === null || String(v).trim() === '';
    });
}

const NEVER_SENT_CODES = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'];

/**
 * 'auth' | 'retry' | 'ambiguous' | 'permanent' según respuesta de la API.
 * Sin respuesta: solo es 'retry' si la petición nunca llegó a Meta;
 * cualquier otro caso es 'ambiguous' (puede haberse enviado).
 */
export function classifyError(err) {
    const status = err?.response?.status;
    const code = err?.response?.data?.error?.code;
    if (status === 401 || code === 190) return 'auth';
    if (!err?.response) return NEVER_SENT_CODES.includes(err?.code) ? 'retry' : 'ambiguous';
    if (status === 429 || status >= 500) return 'retry';
    if ([130429, 131056, 131000].includes(code)) return 'retry';
    return 'permanent';
}

async function postMessage(payload, { http = axios, timeoutMs } = {}) {
    const token = process.env.WHATSAPP_TOKEN;
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneId) throw new Error('WHATSAPP_TOKEN no configurado');
    const version = process.env.WHATSAPP_API_VERSION || 'v25.0';
    const url = `https://graph.facebook.com/${version}/${phoneId}/messages`;
    const { data } = await http.post(url, payload, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        timeout: timeoutMs || 10000,
    });
    return { waMessageId: data?.messages?.[0]?.id };
}

export async function sendTemplate({ to, tpl, values }, opts = {}) {
    return postMessage(buildTemplatePayload({ to, tpl, values }), opts);
}

/**
 * Plantilla sin variables a un número internacional tal como lo entrega Meta (wa_id).
 */
export async function sendPlainTemplate({ waId, name, language }, opts = {}) {
    return postMessage(
        {
            messaging_product: 'whatsapp',
            to: String(waId).replace(/\D/g, ''),
            type: 'template',
            template: { name, language: { code: language } },
        },
        opts
    );
}
