import Fulfillment, { FULFILLMENT_STATUSES } from '../models/Fulfillment.js';
import Order from '../models/Order.js';
import { updateFulfillmentStatus } from './orderSync.js';
import { consultarPorTransportadora, resolveScraperKey, carrierGroup, isUnsupportedOnVercel } from './trackingDispatcher.js';

export const STATUS_RANK = { Preparando: 0, Enviado: 1, 'En camino': 2, Novedad: 2, Entregado: 3 };

const BROWSER_MIN_BUDGET_MS = 12000;

// Decide (sin I/O) si el resultado del scraper debe aplicarse al fulfillment.
export function decideUpdate(fulfillment, scraped) {
    if (!scraped) return { update: false, status: null, reason: 'no_data' };
    const status = scraped.estadoActual;
    if (!FULFILLMENT_STATUSES.includes(status)) {
        return { update: false, status: status ?? null, reason: 'invalid_status' };
    }
    const current = fulfillment.status;
    if (current === 'Entregado') return { update: false, status, reason: 'final' };
    if ((STATUS_RANK[status] ?? 0) < (STATUS_RANK[current] ?? 0)) {
        return { update: false, status, reason: 'backwards' };
    }
    if (status === current && (scraped.estadoOriginal || '') === (fulfillment.lastCarrierOriginalStatus || '')) {
        return { update: false, status, reason: 'unchanged' };
    }
    return { update: true, status, reason: 'changed' };
}

export function isBrowserLaunchError(err) {
    const msg = typeof err === 'string' ? err : err?.message || '';
    return /Failed to launch|executablePath|Could not find (Chrome|browser|expected browser)|chromium.*(not found|ENOENT)|spawn .*ENOENT/i.test(msg);
}

function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Clasifica un resultado en un bucket de conteo por transportadora.
export function resultBucket(action, reason) {
    if (action === 'updated') return 'updated';
    if (action === 'unchanged') {
        if (reason === 'no_data') return 'noData';
        // estado inválido del scraper: contarlo como error, no como sin cambios
        if (reason === 'invalid_status') return 'error';
        return 'unchanged';
    }
    if (action === 'error') return reason === 'timeout' ? 'timeout' : 'error';
    if (action === 'skipped') return 'skipped';
    return 'error';
}

// Campos de último error de transportadora a persistir según el resultado.
export function carrierErrorPatch(action, reason, now = new Date()) {
    const bucket = resultBucket(action, reason);
    if (bucket === 'timeout' || bucket === 'error') {
        return { lastCarrierError: String(reason).slice(0, 300), lastCarrierErrorAt: now };
    }
    if (bucket === 'noData') return { lastCarrierError: 'no_data', lastCarrierErrorAt: now };
    if (bucket === 'updated' || bucket === 'unchanged') {
        return { lastCarrierError: '', lastCarrierErrorAt: null };
    }
    return {};
}

export function tallyByCarrier(results) {
    const out = {};
    for (const r of results || []) {
        const k = r.carrier || 'none';
        out[k] ??= { updated: 0, unchanged: 0, noData: 0, error: 0, timeout: 0, skipped: 0 };
        out[k][resultBucket(r.action, r.reason)]++;
    }
    return out;
}

function markChecked(id, extra = {}) {
    return Fulfillment.updateOne(
        { _id: id },
        { $set: { lastCarrierCheckAt: new Date(), ...extra } },
        { timestamps: false }
    ).catch((e) => console.error('Error marcando lastCarrierCheckAt:', e.message));
}

export async function runTrackingSync({ group = 'http', budgetMs, limit } = {}) {
    const startedAt = Date.now();
    const budget = Number(budgetMs) || Number(process.env.CRON_TIME_BUDGET_MS) || 25000;
    const isBrowser = group === 'browser';
    const concurrency = isBrowser ? 1 : 4;
    const maxItems = Math.max(
        1,
        Number(limit) || (isBrowser ? Number(process.env.TRACKING_BROWSER_MAX) || 3 : 40)
    );
    const remaining = () => budget - (Date.now() - startedAt);

    const summary = {
        group, selected: 0, processed: 0, updated: 0, unchanged: 0,
        skipped: 0, prefiltered: 0, noScraper: 0, errors: 0,
        stoppedByBudget: false, browserUnavailable: false, results: [],
    };
    // Invariante: processed === updated + unchanged + errors + skipped.
    // Solo cuentan items que entraron a processOne; los descartados antes
    // (pickup, unsupported_on_vercel) van en `prefiltered`, no en `skipped`.
    const addResult = (f, carrier, action, reason, status = null) => {
        summary.results.push({
            fulfillmentId: String(f._id), orderId: f.orderId, guia: f.trackingNumber,
            carrier, action, reason, status,
        });
    };

    const activeFilter = {
        status: { $in: ['Enviado', 'En camino', 'Novedad'] },
        trackingNumber: { $nin: ['', null] },
    };

    // Backfill: clasifica docs sin trackingGroup (cache de clave/grupo del scraper).
    const unclassified = await Fulfillment.find({ ...activeFilter, trackingGroup: null })
        .select('trackingCompany trackingUrl')
        .limit(500)
        .lean();
    if (unclassified.length) {
        const ops = [];
        for (const d of unclassified) {
            const k = await resolveScraperKey(d.trackingCompany, d.trackingUrl);
            ops.push({
                updateOne: {
                    filter: { _id: d._id },
                    update: { $set: { trackingCarrierKey: k, trackingGroup: k ? carrierGroup(k) || 'none' : 'none' } },
                },
            });
        }
        await Fulfillment.bulkWrite(ops, { ordered: false, timestamps: false });
    }
    summary.noScraper = await Fulfillment.countDocuments({ ...activeFilter, trackingGroup: 'none' });

    const candidates = await Fulfillment.find({ ...activeFilter, trackingGroup: group })
        .sort({ lastCarrierCheckAt: 1 })
        .limit(maxItems)
        .lean();

    const pickupIds = new Set(
        (await Order.find({
            _id: { $in: [...new Set(candidates.map((c) => c.orderId))] },
            deliveryMethod: 'pickup',
        }).distinct('_id')).map(String)
    );

    const queue = [];
    for (const f of candidates) {
        // trackingCompany/trackingUrl pueden cambiar: recomputa y corrige la clave guardada.
        const key = await resolveScraperKey(f.trackingCompany, f.trackingUrl);
        const newGroup = key ? carrierGroup(key) || 'none' : 'none';
        if ((key || null) !== (f.trackingCarrierKey || null) || newGroup !== f.trackingGroup) {
            await Fulfillment.updateOne(
                { _id: f._id },
                { $set: { trackingCarrierKey: key, trackingGroup: newGroup } },
                { timestamps: false }
            ).catch((e) => console.error('Error corrigiendo trackingGroup:', e.message));
            if (newGroup !== group) continue; // cambió de grupo: lo tomará otro cron
        }
        if (pickupIds.has(String(f.orderId))) {
            summary.prefiltered++;
            addResult(f, key, 'skipped', 'pickup');
            await markChecked(f._id);
            continue;
        }
        if (isUnsupportedOnVercel(key)) {
            summary.prefiltered++;
            addResult(f, key, 'skipped', 'unsupported_on_vercel');
            await markChecked(f._id);
            continue;
        }
        queue.push({ f, key });
    }
    summary.selected = queue.length;

    let cursor = 0;
    let stop = false;
    let firstBrowserCall = true;

    async function processOne({ f, key }) {
        const isFirstBrowser = isBrowser && firstBrowserCall;
        firstBrowserCall = false;
        let browserFailure = false;
        let outcome = { action: 'error', reason: 'unknown' };
        try {
            const timeoutMs = remaining() - 2000;
            const scraped = await withTimeout(consultarPorTransportadora(f.trackingNumber, key, { timeoutMs }), timeoutMs);
            const decision = decideUpdate(f, scraped);
            if (decision.update) {
                const date = scraped.fechaActualizacion ? new Date(scraped.fechaActualizacion) : null;
                await updateFulfillmentStatus(String(f._id), {
                    status: decision.status,
                    estadoOriginal: scraped.estadoOriginal || '',
                    lastCarrierUpdateAt: date && !Number.isNaN(date.getTime()) ? date : null,
                    source: 'cron_tracking',
                    metadata: { guia: f.trackingNumber, transportadora: key },
                });
                summary.updated++;
                addResult(f, key, 'updated', decision.reason, decision.status);
                outcome = { action: 'updated', reason: decision.reason };
            } else {
                summary.unchanged++;
                addResult(f, key, 'unchanged', decision.reason, decision.status);
                outcome = { action: 'unchanged', reason: decision.reason };
            }
        } catch (error) {
            if (isFirstBrowser && isBrowserLaunchError(error)) {
                browserFailure = true;
                summary.browserUnavailable = true;
                stop = true;
                summary.skipped++;
                addResult(f, key, 'skipped', 'browser_unavailable');
                outcome = { action: 'skipped', reason: 'browser_unavailable' };
            } else {
                summary.errors++;
                const msg = error?.message ?? String(error);
                const reason = msg === 'timeout' ? 'timeout' : msg;
                addResult(f, key, 'error', reason);
                outcome = { action: 'error', reason };
            }
        }
        if (!browserFailure) await markChecked(f._id, carrierErrorPatch(outcome.action, outcome.reason));
    }

    async function worker() {
        while (!stop) {
            if (cursor >= queue.length) return;
            if (remaining() - 2000 < 1000 || (isBrowser && remaining() < BROWSER_MIN_BUDGET_MS)) {
                summary.stoppedByBudget = true;
                return;
            }
            const item = queue[cursor++];
            summary.processed++;
            await processOne(item);
        }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    summary.byCarrier = tallyByCarrier(summary.results);
    return summary;
}
