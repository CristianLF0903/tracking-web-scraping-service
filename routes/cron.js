import { Router } from 'express';
import Fulfillment from '../models/Fulfillment.js';
import Order from '../models/Order.js';
import { syncInvoiceForOrder, syncOrderFromShopify } from '../services/orderSync.js';
import { runTrackingSync } from '../services/trackingSync.js';
import { runExxeGuidesSync } from '../services/exxeGuides.js';
import { runInvoiceProgressSync } from '../services/invoiceProgress.js';
import { dispatchPending } from '../services/notifications.js';

const router = Router();

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Despacha notificaciones pendientes con el presupuesto restante; nunca lanza
async function dispatchWithRemaining(budgetMs, startedAt) {
    const remaining = budgetMs - (Date.now() - startedAt);
    if (remaining < 3000) return { skipped: 'no_budget' };
    try {
        return await dispatchPending({ budgetMs: remaining - 1000 });
    } catch (e) {
        console.error('Error despachando notificaciones:', e.message);
        return { error: e.message };
    }
}

// ─── GET /api/cron/complete-orders ────────────────────────────────────────────
// Busca órdenes con fulfillments en estado "Preparando" y consulta Shopify para completar guías.
router.get('/complete-orders', async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 40, 1), 200);

    try {
        // Órdenes menos recientemente consultadas primero (null primero)
        const batch = await Fulfillment.aggregate([
            { $match: { status: 'Preparando' } },
            { $group: { _id: '$orderId', last: { $min: '$lastShopifyCheckAt' } } },
            { $sort: { last: 1 } },
            { $limit: limit },
        ]);
        const allBatchIds = batch.map((b) => b._id);
        const pickupIds = new Set(
            (await Order.find({ _id: { $in: allBatchIds }, deliveryMethod: 'pickup' }).distinct('_id')).map(String)
        );
        const batchIds = allBatchIds.filter((id) => !pickupIds.has(String(id)));
        if (pickupIds.size > 0) {
            // Rotar fuera de la cola: no se sincronizan, solo se marcan como consultadas
            await Fulfillment.updateMany(
                { orderId: { $in: [...pickupIds] }, status: 'Preparando' },
                { $set: { lastShopifyCheckAt: new Date() } },
                { timestamps: false }
            ).catch((e) => console.error('Error marcando lastShopifyCheckAt (pickup):', e.message));
        }

        const [pendingCount] = await Fulfillment.aggregate([
            { $match: { status: 'Preparando' } },
            { $group: { _id: '$orderId' } },
            { $count: 'total' },
        ]);
        const totalPending = pendingCount?.total || 0;

        const results = [];
        let updatedCount = 0;
        let errorCount = 0;
        let processed = 0;
        let stoppedByBudget = false;
        const budgetMs = Number(process.env.CRON_TIME_BUDGET_MS) || 25000;
        const startedAt = Date.now();

        for (const orderId of batchIds) {
            if (Date.now() - startedAt > budgetMs) {
                stoppedByBudget = true;
                break;
            }
            processed++;
            try {
                const syncResult = await syncOrderFromShopify(orderId, {
                    source: 'cron_fulfillments',
                    includeInvoiceMetafield: false,
                });

                const hasShippedOrLater = syncResult.fulfillments.some(
                    (f) => f.status !== 'Preparando'
                );
                if (hasShippedOrLater) updatedCount++;

                results.push({
                    orderId,
                    updated: hasShippedOrLater,
                    eventsCreated: syncResult.eventsCreated.length,
                });
            } catch (error) {
                errorCount++;
                results.push({
                    orderId,
                    error: error.message,
                });
            }

            // Marcar como consultada (éxito o error) para rotar las órdenes atascadas
            await Fulfillment.updateMany(
                { orderId, status: 'Preparando' },
                { $set: { lastShopifyCheckAt: new Date() } },
                { timestamps: false }
            ).catch((e) => console.error('Error marcando lastShopifyCheckAt:', e.message));

            // Respetar rate limit REST de Shopify (~2 req/s)
            await sleep(500);
        }

        return res.json({
            success: true,
            totalPendingOrders: totalPending,
            processed,
            stoppedByBudget,
            updated: updatedCount,
            errors: errorCount,
            results,
        });
    } catch (error) {
        console.error('Error en GET /api/cron/complete-orders:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/cron/sync-invoices ──────────────────────────────────────────────
// Revisa órdenes con invoiceNumber = "Sin facturar" y actualiza desde el metafield "factura" de Shopify.
router.get('/sync-invoices', async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);

    try {
        const pendingOrders = await Order.find({ invoiceNumber: 'Sin facturar', cancelledAt: null })
            .sort({ invoiceCheckedAt: 1, shopifyCreatedAt: -1 })
            .limit(limit)
            .select('_id orderNumber')
            .lean();

        const results = [];
        let updatedCount = 0;
        let errorCount = 0;
        let processed = 0;
        let stoppedByBudget = false;
        const budgetMs = Number(process.env.CRON_TIME_BUDGET_MS) || 25000;
        const startedAt = Date.now();

        for (const ord of pendingOrders) {
            if (Date.now() - startedAt > budgetMs) {
                stoppedByBudget = true;
                break;
            }
            processed++;
            try {
                const resInvoice = await syncInvoiceForOrder(ord._id, {
                    source: 'cron_invoices',
                });
                if (resInvoice.updated) updatedCount++;
                results.push({
                    orderId: ord._id,
                    orderNumber: ord.orderNumber,
                    updated: resInvoice.updated,
                    invoiceNumber: resInvoice.invoiceNumber,
                });
            } catch (error) {
                errorCount++;
                results.push({
                    orderId: ord._id,
                    orderNumber: ord.orderNumber,
                    error: error.message,
                });
            }

            // Marcar como revisada (éxito o error) para rotar
            await Order.updateOne(
                { _id: ord._id },
                { $set: { invoiceCheckedAt: new Date() } },
                { timestamps: false }
            ).catch((e) => console.error('Error marcando invoiceCheckedAt:', e.message));

            await sleep(500);
        }

        const notifications = await dispatchWithRemaining(budgetMs, startedAt);

        return res.json({
            success: true,
            notifications,
            checked: processed,
            processed,
            stoppedByBudget,
            updated: updatedCount,
            stillPending: processed - updatedCount - errorCount,
            errors: errorCount,
            results,
        });
    } catch (error) {
        console.error('Error en GET /api/cron/sync-invoices:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/cron/tracking-sync?group=http|browser&limit=N ──────────────────
// Consulta las transportadoras de guías en tránsito y actualiza estados (reemplaza n8n).
router.get('/tracking-sync', async (req, res) => {
    const group = String(req.query.group || 'http');
    if (!['http', 'browser'].includes(group)) {
        return res.status(400).json({ success: false, message: 'group debe ser "http" o "browser".' });
    }
    const parsedLimit = parseInt(req.query.limit, 10);
    const limit = parsedLimit > 0 ? Math.min(parsedLimit, 200) : undefined;
    const budgetMs = Number(process.env.CRON_TIME_BUDGET_MS) || 25000;

    try {
        const startedAt = Date.now();
        const result = await runTrackingSync({ group, budgetMs, limit });
        const notifications = await dispatchWithRemaining(budgetMs, startedAt);
        return res.json({ success: true, ...result, notifications });
    } catch (error) {
        console.error('Error en GET /api/cron/tracking-sync:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/cron/exxe-guides?limit=N ────────────────────────────────────────
// Busca órdenes con tag exxe-logistica, facturadas y sin guía; consulta Exxe por factura y crea el fulfillment en Shopify con la guía.
router.get('/exxe-guides', async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 40, 1), 200);
    const budgetMs = Number(process.env.CRON_TIME_BUDGET_MS) || 25000;

    try {
        const startedAt = Date.now();
        const result = await runExxeGuidesSync({ budgetMs, limit });
        const notifications = await dispatchWithRemaining(budgetMs, startedAt);
        return res.json({ success: true, ...result, notifications });
    } catch (error) {
        console.error('Error en GET /api/cron/exxe-guides:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/cron/invoice-progress?limit=N ───────────────────────────────────
// Marca "En curso" en Shopify los FulfillmentOrders abiertos de órdenes ya facturadas.
router.get('/invoice-progress', async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    const budgetMs = Number(process.env.CRON_TIME_BUDGET_MS) || 25000;

    try {
        const startedAt = Date.now();
        const result = await runInvoiceProgressSync({ budgetMs, limit });
        const notifications = await dispatchWithRemaining(budgetMs, startedAt);
        return res.json({ success: true, notifications, ...result });
    } catch (error) {
        console.error('Error en GET /api/cron/invoice-progress:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/cron/notifications?limit=N ──────────────────────────────────────
// Despacha notificaciones de WhatsApp pendientes.
router.get('/notifications', async (req, res) => {
    const parsedLimit = parseInt(req.query.limit, 10);
    const limit = parsedLimit > 0 ? Math.min(parsedLimit, 200) : undefined;
    const budgetMs = Number(process.env.CRON_TIME_BUDGET_MS) || 25000;

    try {
        const result = await dispatchPending({ budgetMs, limit });
        return res.json({ success: true, ...result });
    } catch (error) {
        console.error('Error en GET /api/cron/notifications:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

export default router;
