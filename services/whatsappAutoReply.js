import crypto from 'node:crypto';
import InboundMessageModel from '../models/InboundMessage.js';
import { sendPlainTemplate, classifyError } from '../lib/whatsapp.js';

// Tipos de mensaje entrante que no reciben respuesta automática
const IGNORED_TYPES = ['reaction', 'system'];

export function autoReplyConfig() {
    return {
        enabled:
            String(process.env.WHATSAPP_AUTOREPLY_ENABLED ?? 'true').toLowerCase() !== 'false',
        name: process.env.WHATSAPP_AUTOREPLY_TEMPLATE || 'linea_informativa',
        language: process.env.WHATSAPP_AUTOREPLY_LANGUAGE || 'es_CO',
        cooldownMin: Number(process.env.WHATSAPP_AUTOREPLY_COOLDOWN_MIN) || 0,
    };
}

// Valida X-Hub-Signature-256 (HMAC-SHA256 del body crudo con el App Secret)
export function verifySignature(rawBody, header, secret) {
    if (!rawBody || !header || !secret) return false;
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    const a = Buffer.from(String(header));
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Extrae mensajes entrantes del payload del webhook (ignora statuses)
export function extractMessages(body, phoneNumberId) {
    const out = [];
    if (body?.object !== 'whatsapp_business_account') return out;
    for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
            if (change?.field !== 'messages') continue;
            const value = change.value || {};
            if (phoneNumberId && value.metadata?.phone_number_id !== phoneNumberId) continue;
            for (const m of value.messages || []) {
                if (!m?.id || !m?.from) continue;
                out.push({ id: m.id, from: m.from, type: m.type || '' });
            }
        }
    }
    return out;
}

// Responde un mensaje entrante con la plantilla informativa; nunca lanza
async function replyOne(msg, cfg, { InboundMessage, send, http }) {
    try {
        await InboundMessage.create({ _id: msg.id, from: msg.from, type: msg.type });
    } catch (err) {
        if (err && (err.code === 11000 || /E11000/.test(err.message || ''))) return 'duplicate';
        throw err;
    }

    const skip = async (reason) => {
        await InboundMessage.updateOne(
            { _id: msg.id },
            { $set: { replyStatus: 'skipped', skipReason: reason } }
        );
        return 'skipped';
    };

    if (IGNORED_TYPES.includes(msg.type)) return skip(`type_${msg.type}`);
    if (cfg.cooldownMin > 0) {
        const since = new Date(Date.now() - cfg.cooldownMin * 60 * 1000);
        const recent = await InboundMessage.findOne({
            from: msg.from,
            replyStatus: 'sent',
            repliedAt: { $gte: since },
        }).lean();
        if (recent) return skip('cooldown');
    }

    try {
        const { waMessageId } = await send(
            { waId: msg.from, name: cfg.name, language: cfg.language },
            { http, timeoutMs: 8000 }
        );
        await InboundMessage.updateOne(
            { _id: msg.id },
            { $set: { replyStatus: 'sent', repliedAt: new Date(), replyWaMessageId: waMessageId } }
        );
        return 'sent';
    } catch (err) {
        const detail = err?.response?.data?.error?.message || err?.message || String(err);
        await InboundMessage.updateOne(
            { _id: msg.id },
            { $set: { replyStatus: 'failed', lastError: `${classifyError(err)}: ${detail}`.slice(0, 500) } }
        );
        console.warn('[whatsapp-autoreply] envío falló:', detail);
        return 'failed';
    }
}

// Procesa el payload del webhook; devuelve conteos
export async function handleWebhook(body, { http } = {}, deps = {}) {
    const cfg = autoReplyConfig();
    const result = { received: 0, sent: 0, skipped: 0, failed: 0, duplicate: 0 };
    const messages = extractMessages(body, process.env.WHATSAPP_PHONE_NUMBER_ID);
    result.received = messages.length;
    if (!messages.length) return result;
    if (!cfg.enabled) return { ...result, disabled: 'flag_off' };
    if (!process.env.WHATSAPP_TOKEN) return { ...result, disabled: 'no_token' };

    const ctx = {
        InboundMessage: deps.InboundMessage || InboundMessageModel,
        send: deps.send || sendPlainTemplate,
        http,
    };
    for (const msg of messages) {
        const outcome = await replyOne(msg, cfg, ctx);
        result[outcome]++;
    }
    return result;
}
