import Fulfillment from '../models/Fulfillment.js';
import Order from '../models/Order.js';
import * as defaultShopifyClient from '../lib/shopify.js';

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * FulfillmentOrders a marcar "En curso": solo los OPEN (IN_PROGRESS ya está hecho),
 * de cualquier método de entrega (incluye pickup).
 */
export function selectProgressFulfillmentOrders(fos) {
    return (fos || []).filter((fo) => fo?.status === 'OPEN');
}

/**
 * Busca órdenes facturadas con fulfillments en "Preparando" y marca "En curso" en Shopify
 * sus FulfillmentOrders abiertos (aplica a todas las órdenes, no solo Exxe).
 */
export async function runInvoiceProgressSync({
    budgetMs,
    limit = 30,
    shopifyClient = defaultShopifyClient,
} = {}) {
    const pendingIds = await Fulfillment.distinct('orderId', { status: 'Preparando' });

    const filter = {
        _id: { $in: pendingIds },
        invoiceNumber: { $nin: ['Sin facturar', '', null] },
        cancelledAt: null,
        invoiceProgressReportedAt: null,
    };

    const orders = await Order.find(filter)
        .sort({ invoiceProgressCheckedAt: 1, shopifyCreatedAt: -1 })
        .limit(limit)
        .select('_id orderNumber invoiceNumber')
        .lean();
    const totalPending = await Order.countDocuments(filter);

    const results = [];
    let processed = 0;
    let reported = 0;
    let nothingOpen = 0;
    let errors = 0;
    let stoppedByBudget = false;
    const startedAt = Date.now();

    for (const order of orders) {
        if (budgetMs && Date.now() - startedAt > budgetMs) {
            stoppedByBudget = true;
            break;
        }
        processed++;
        const base = {
            orderId: order._id,
            orderNumber: order.orderNumber,
            invoiceNumber: order.invoiceNumber,
        };

        try {
            const openFos = await shopifyClient.getOpenFulfillmentOrders(order._id);
            const targets = selectProgressFulfillmentOrders(openFos);

            for (const fo of targets) {
                await shopifyClient.reportFulfillmentOrderProgress(fo.id, {
                    reasonNotes: `Facturado ${order.invoiceNumber}`,
                });
            }

            await Order.updateOne(
                { _id: order._id },
                { $set: { invoiceProgressReportedAt: new Date(), invoiceProgressError: '' } },
                { timestamps: false }
            );

            if (targets.length > 0) {
                reported++;
                results.push({ ...base, status: 'reported', count: targets.length });
            } else {
                nothingOpen++;
                results.push({ ...base, status: 'nothing_open' });
            }
        } catch (error) {
            errors++;
            results.push({ ...base, error: error.message });
            await Order.updateOne(
                { _id: order._id },
                { $set: { invoiceProgressError: String(error.message).slice(0, 500) } },
                { timestamps: false }
            ).catch((e) => console.error('Error guardando invoiceProgressError:', e.message));
        } finally {
            // Marcar como revisada (éxito o error) para rotar
            await Order.updateOne(
                { _id: order._id },
                { $set: { invoiceProgressCheckedAt: new Date() } },
                { timestamps: false }
            ).catch((e) => console.error('Error marcando invoiceProgressCheckedAt:', e.message));
        }

        // Respetar rate limit de Shopify
        await sleep(300);
    }

    return { totalPending, processed, stoppedByBudget, reported, nothingOpen, errors, results };
}
