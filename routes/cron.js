import { Router } from 'express';
import Fulfillment from '../models/Fulfillment.js';
import Order from '../models/Order.js';
import { syncInvoiceForOrder, syncOrderFromShopify } from '../services/orderSync.js';

const router = Router();

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── GET /api/cron/complete-orders ────────────────────────────────────────────
// Busca órdenes con fulfillments en estado "Preparando" y consulta Shopify para completar guías.
router.get('/complete-orders', async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 40, 1), 200);

    try {
        const pendingOrderIds = await Fulfillment.distinct('orderId', { status: 'Preparando' });
        const batchIds = pendingOrderIds.slice(0, limit);

        const results = [];
        let updatedCount = 0;
        let errorCount = 0;

        for (const orderId of batchIds) {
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

            // Respetar rate limit REST de Shopify (~2 req/s)
            await sleep(500);
        }

        return res.json({
            success: true,
            totalPendingOrders: pendingOrderIds.length,
            processed: batchIds.length,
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
        const pendingOrders = await Order.find({ invoiceNumber: 'Sin facturar' })
            .sort({ shopifyCreatedAt: -1, createdAt: -1 })
            .limit(limit)
            .select('_id orderNumber')
            .lean();

        const results = [];
        let updatedCount = 0;
        let errorCount = 0;

        for (const ord of pendingOrders) {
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

            await sleep(500);
        }

        return res.json({
            success: true,
            checked: pendingOrders.length,
            updated: updatedCount,
            stillPending: pendingOrders.length - updatedCount - errorCount,
            errors: errorCount,
            results,
        });
    } catch (error) {
        console.error('Error en GET /api/cron/sync-invoices:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

export default router;
