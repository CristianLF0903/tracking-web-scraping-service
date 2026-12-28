import Fulfillment from '../models/Fulfillment.js';
import Order from '../models/Order.js';
import * as defaultShopifyClient from '../lib/shopify.js';

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Shopify rechaza fulfillmentOrderReportProgress para estos métodos de entrega
export const NON_REPORTABLE_METHOD_TYPES = ['PICK_UP', 'NONE'];

/**
 * FulfillmentOrders a marcar "En curso": solo los OPEN (IN_PROGRESS ya está hecho),
 * excepto los de métodos de entrega que no admiten reportar progreso (pickup, none).
 */
export function selectProgressFulfillmentOrders(fos) {
    return (fos || []).filter(
        (fo) =>
            fo?.status === 'OPEN' &&
            !NON_REPORTABLE_METHOD_TYPES.includes(String(fo.deliveryMethod?.methodType).toUpperCase())
    );
}

/**
 * Marca "En curso" en Shopify los FulfillmentOrders abiertos de una orden facturada.
 * Nunca lanza: devuelve { status: 'reported', count } | { status: 'nothing_open' } | { status: 'error', error }.
 */
export async function reportInvoiceProgressForOrder(
    order,
    { shopifyClient = defaultShopifyClient } = {}
) {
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

        return targets.length > 0
            ? { status: 'reported', count: targets.length }
            : { status: 'nothing_open' };
    } catch (error) {
        await Order.updateOne(
            { _id: order._id },
            { $set: { invoiceProgressError: String(error.message).slice(0, 500) } },
            { timestamps: false }
        ).catch((e) => console.error('Error guardando invoiceProgressError:', e.message));
        return { status: 'error', error: error.message };
    } finally {
        // Marcar como revisada (éxito o error) para rotar
        await Order.updateOne(
            { _id: order._id },
            { $set: { invoiceProgressCheckedAt: new Date() } },
            { timestamps: false }
        ).catch((e) => console.error('Error marcando invoiceProgressCheckedAt:', e.message));
    }
}

/**
 * Busca órdenes facturadas con fulfillments en "Preparando" y marca "En curso" en Shopify
 * sus FulfillmentOrders abiertos (aplica a todas las órdenes, no solo Exxe).
 */
export async function runInvoiceProgressSync({
    budgetMs,
    limit = 15,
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

        const res = await reportInvoiceProgressForOrder(order, { shopifyClient });
        if (res.status === 'reported') {
            reported++;
            results.push({ ...base, status: 'reported', count: res.count });
        } else if (res.status === 'nothing_open') {
            nothingOpen++;
            results.push({ ...base, status: 'nothing_open' });
        } else {
            errors++;
            results.push({ ...base, error: res.error });
        }

        // Respetar rate limit de Shopify
        await sleep(300);
    }

    return { totalPending, processed, stoppedByBudget, reported, nothingOpen, errors, results };
}
