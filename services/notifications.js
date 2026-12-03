import NotificationModel from '../models/Notification.js';
import OrderModel from '../models/Order.js';
import FulfillmentModel from '../models/Fulfillment.js';
import { recordEvent } from '../lib/events.js';
import {
    getTemplateConfig,
    buildValues,
    isValidPhone,
    missingParams,
    classifyError,
    sendTemplate,
} from '../lib/whatsapp.js';

const LEASE_MS = 60 * 1000;
const SEND_GAP_MS = 150;
const MAX_ATTEMPTS = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Triggers que se envían aunque la orden sea de recogida en tienda
const PICKUP_TRIGGERS = ['paid', 'invoice'];

// Devuelve los triggers a encolar según la transición de estado del fulfillment
export function triggersForTransition(prev, next) {
    if (prev === next) return [];
    if (next === 'Enviado' && prev === 'Preparando') return ['shipped'];
    if (next === 'En camino') return prev === 'Novedad' ? ['novelty_resolved'] : ['in_transit'];
    if (next === 'Novedad' && prev !== 'Novedad') return ['novelty'];
    if (next === 'Entregado') return ['delivered'];
    return [];
}

// Clave de idempotencia por trigger
export function dedupeKeyFor({ trigger, orderId, fulfillmentId, noveltySeq = 0 }) {
    if (trigger === 'paid' || trigger === 'invoice') return `${trigger}:${orderId}`;
    if (trigger === 'novelty' || trigger === 'novelty_resolved') {
        return `${trigger}:${fulfillmentId}:${noveltySeq}`;
    }
    return `${trigger}:${fulfillmentId}`;
}

// Interruptor global: WHATSAPP_NOTIFICATIONS_ENABLED=false no encola ni envía
export function notificationsEnabled() {
    return String(process.env.WHATSAPP_NOTIFICATIONS_ENABLED ?? 'true').toLowerCase() !== 'false';
}

// Encola una notificación; nunca lanza
export async function enqueueNotification(
    { trigger, orderId, fulfillmentId = null, noveltySeq = 0 },
    deps = {}
) {
    if (!notificationsEnabled()) return { disabled: true };
    const Notification = deps.Notification || NotificationModel;
    try {
        const dedupeKey = dedupeKeyFor({ trigger, orderId, fulfillmentId, noveltySeq });
        const doc = await Notification.create({
            dedupeKey,
            trigger,
            orderId: String(orderId),
            fulfillmentId,
        });
        return { created: true, dedupeKey, id: doc?._id };
    } catch (err) {
        if (err && (err.code === 11000 || /E11000/.test(err.message || ''))) {
            return { duplicate: true };
        }
        console.warn('[notifications] enqueue falló:', err?.message || err);
        return { error: err?.message || String(err) };
    }
}

// Envía una notificación ya reclamada (status 'sending').
// Retorna: sent | skipped | retried | failed | auth
async function dispatchOne(doc, { http, timeoutMs, deps = {} } = {}) {
    const Notification = deps.Notification || NotificationModel;
    const Order = deps.Order || OrderModel;
    const Fulfillment = deps.Fulfillment || FulfillmentModel;
    const send = deps.sendTemplate || sendTemplate;

    const skip = async (reason) => {
        await Notification.updateOne(
            { _id: doc._id },
            { $set: { status: 'skipped', skipReason: reason, lockedUntil: null } }
        );
        return 'skipped';
    };

    const order = await Order.findById(doc.orderId).lean();
    if (!order) return skip('order_not_found');
    if (order.cancelledAt) return skip('cancelled');
    if (order.deliveryMethod === 'pickup' && !PICKUP_TRIGGERS.includes(doc.trigger)) {
        return skip('pickup');
    }
    const fulfillment = doc.fulfillmentId
        ? await Fulfillment.findById(doc.fulfillmentId).lean()
        : null;

    const cfg = (await getTemplateConfig()) || {};
    const tpl = cfg[doc.trigger];
    if (!tpl || tpl.enabled === false || !tpl.name) return skip('template_disabled');

    const to = order.customer?.phone;
    if (!isValidPhone(to)) return skip('invalid_phone');

    const values = buildValues(order, fulfillment);
    const missing = missingParams(tpl, values);
    if (missing.length) return skip(`missing_param:${missing.join(',')}`);

    try {
        const { waMessageId } = await send({ to, tpl, values }, { http, timeoutMs });
        await Notification.updateOne(
            { _id: doc._id },
            {
                $set: {
                    status: 'sent',
                    sentAt: new Date(),
                    waMessageId,
                    to,
                    templateName: tpl.name,
                    lockedUntil: null,
                },
            }
        );
        await recordEvent({
            orderId: doc.orderId,
            fulfillmentId: doc.fulfillmentId,
            type: 'NOTIFICATION_SENT',
            field: 'trigger',
            newValue: doc.trigger,
            source: 'cron_notifications',
            metadata: { dedupeKey: doc.dedupeKey, templateName: tpl.name, waMessageId },
        }).catch((e) => console.warn('[notifications] evento falló:', e?.message));
        return 'sent';
    } catch (err) {
        const kind = classifyError(err);
        const message = String(err?.message || err).slice(0, 500);
        if (kind === 'auth') {
            // Revertir: el intento no cuenta, se aborta el lote
            await Notification.updateOne(
                { _id: doc._id },
                {
                    $set: { status: 'pending', lockedUntil: null, lastError: message },
                    $inc: { attempts: -1 },
                }
            );
            return 'auth';
        }
        if (kind === 'retry' && doc.attempts < MAX_ATTEMPTS) {
            const delayMs = (doc.attempts === 1 ? 1 : 3) * 60 * 60 * 1000;
            await Notification.updateOne(
                { _id: doc._id },
                {
                    $set: {
                        status: 'pending',
                        nextAttemptAt: new Date(Date.now() + delayMs),
                        lastError: message,
                        lockedUntil: null,
                    },
                }
            );
            return 'retried';
        }
        const lastError = kind === 'ambiguous' ? `ambiguous_no_response: ${message}` : message;
        await Notification.updateOne(
            { _id: doc._id },
            { $set: { status: 'failed', lastError, lockedUntil: null } }
        );
        await recordEvent({
            orderId: doc.orderId,
            fulfillmentId: doc.fulfillmentId,
            type: 'NOTIFICATION_FAILED',
            field: 'trigger',
            newValue: doc.trigger,
            source: 'cron_notifications',
            metadata: { dedupeKey: doc.dedupeKey, error: lastError },
        }).catch((e) => console.warn('[notifications] evento falló:', e?.message));
        return 'failed';
    }
}

function whatsappEnabled() {
    return Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

// Reclama atómicamente una notificación pendiente
function claim(Notification, filter) {
    const now = new Date();
    return Notification.findOneAndUpdate(
        { ...filter, status: 'pending', nextAttemptAt: { $lte: now } },
        {
            $set: { status: 'sending', lockedUntil: new Date(now.getTime() + LEASE_MS) },
            $inc: { attempts: 1 },
        },
        { returnDocument: 'after' }
    );
}

// Procesa la cola de pendientes dentro de un presupuesto de tiempo
export async function dispatchPending(
    { budgetMs = 20000, limit = Number(process.env.WHATSAPP_MAX_PER_RUN) || 50, http } = {},
    deps = {}
) {
    if (!notificationsEnabled()) return { disabled: 'flag_off' };
    if (!whatsappEnabled()) return { disabled: 'no_token' };
    const Notification = deps.Notification || NotificationModel;
    const result = {
        sent: 0,
        failed: 0,
        skipped: 0,
        expired: 0,
        retried: 0,
        authError: false,
        stoppedByBudget: false,
    };
    const started = Date.now();
    const maxAgeH = Number(process.env.NOTIFY_MAX_AGE_HOURS) || 48;

    const exp = await Notification.updateMany(
        { status: 'pending', createdAt: { $lt: new Date(Date.now() - maxAgeH * 3600 * 1000) } },
        { $set: { status: 'expired' } }
    );
    result.expired = exp?.modifiedCount || 0;
    await Notification.updateMany(
        { status: 'sending', lockedUntil: { $lt: new Date() } },
        { $set: { status: 'failed', lastError: 'lease_expired', lockedUntil: null } }
    );

    const candidates = await Notification.find({
        status: 'pending',
        nextAttemptAt: { $lte: new Date() },
    })
        .sort({ createdAt: 1 })
        .limit(limit)
        .lean();

    let first = true;
    for (const cand of candidates) {
        const remaining = budgetMs - (Date.now() - started);
        if (remaining < 1500) {
            result.stoppedByBudget = true;
            break;
        }
        const doc = await claim(Notification, { _id: cand._id });
        if (!doc) continue;
        if (!first) await sleep(SEND_GAP_MS);
        first = false;
        const left = budgetMs - (Date.now() - started);
        const sendTimeout = Math.max(1000, Math.min(10000, left - 500));
        const outcome = await dispatchOne(doc, { http, timeoutMs: sendTimeout, deps });
        if (outcome === 'auth') {
            result.authError = true;
            break;
        }
        if (outcome === 'sent') result.sent++;
        else if (outcome === 'failed') result.failed++;
        else if (outcome === 'skipped') result.skipped++;
        else if (outcome === 'retried') result.retried++;
    }
    return result;
}

// Envío inmediato de una notificación concreta; nunca lanza
export async function dispatchByKey(key, { http, timeoutMs = 8000 } = {}, deps = {}) {
    try {
        if (!notificationsEnabled()) return { disabled: 'flag_off' };
        if (!whatsappEnabled()) return { disabled: 'no_token' };
        const Notification = deps.Notification || NotificationModel;
        let timer;
        const timeout = new Promise((resolve) => {
            timer = setTimeout(() => resolve({ timeout: true }), timeoutMs);
        });
        const work = (async () => {
            const doc = await claim(Notification, { dedupeKey: key });
            if (!doc) return { claimed: false };
            const outcome = await dispatchOne(doc, {
                http,
                timeoutMs: Math.max(1000, timeoutMs - 500),
                deps,
            });
            return { claimed: true, outcome };
        })();
        try {
            return await Promise.race([work, timeout]);
        } finally {
            clearTimeout(timer);
        }
    } catch (err) {
        console.warn('[notifications] dispatchByKey falló:', err?.message || err);
        return { error: err?.message || String(err) };
    }
}
