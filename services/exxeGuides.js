import Fulfillment from '../models/Fulfillment.js';
import Order from '../models/Order.js';
import * as defaultShopifyClient from '../lib/shopify.js';
import { getTrackingCompany } from '../lib/carriers.js';
import { buscarGuiaPorFactura } from './exxe.js';
import { syncOrderFromShopify } from './orderSync.js';

export const EXXE_TAG = 'exxe-logistica';

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Busca órdenes con tag exxe-logistica, facturadas y sin guía; consulta Exxe por factura
 * y crea el fulfillment en Shopify con la guía.
 */
export async function runExxeGuidesSync({
    budgetMs,
    limit = 40,
    shopifyClient = defaultShopifyClient,
    exxe = { buscarGuiaPorFactura },
} = {}) {
    const pendingIds = await Fulfillment.distinct('orderId', {
        status: 'Preparando',
        $or: [{ trackingNumber: '' }, { trackingNumber: null }],
    });

    // Los tags se guardan sin pasar a minúsculas: comparar sin distinguir mayúsculas
    const filter = {
        _id: { $in: pendingIds },
        tags: { $regex: new RegExp(`^${EXXE_TAG}$`, 'i') },
        invoiceNumber: { $nin: ['Sin facturar', '', null] },
        cancelledAt: null,
        deliveryMethod: 'shipping',
    };

    const orders = await Order.find(filter)
        .sort({ exxeGuideCheckedAt: 1, shopifyCreatedAt: 1 })
        .limit(limit)
        .select('_id orderNumber invoiceNumber')
        .lean();
    const totalPending = await Order.countDocuments(filter);

    const results = [];
    let processed = 0;
    let fulfilled = 0;
    let notFound = 0;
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
            const found = await exxe.buscarGuiaPorFactura(order.invoiceNumber);
            if (!found) {
                notFound++;
                results.push({ ...base, status: 'no_guide' });
            } else {
                const openFos = await shopifyClient.getOpenFulfillmentOrders(order._id);
                const fos = openFos.filter((f) => f?.deliveryMethod?.methodType !== 'PICK_UP');

                if (fos.length === 0) {
                    // Nada que despachar: solo reflejar el estado actual de Shopify
                    await syncOrderFromShopify(order._id, {
                        source: 'cron_exxe_guides',
                        includeInvoiceMetafield: false,
                    });
                    results.push({ ...base, status: 'no_open_fulfillment_orders', guia: found.guia });
                } else {
                    const company = (await getTrackingCompany(found.trackingUrl)) || 'Exxe';
                    const shopifyFulfillmentId = await shopifyClient.createShopifyFulfillment({
                        fulfillmentOrderIds: fos.map((f) => f.id),
                        trackingInfo: { company, number: found.guia, url: found.trackingUrl },
                        notifyCustomer: process.env.EXXE_NOTIFY_CUSTOMER !== 'false',
                    });
                    await syncOrderFromShopify(order._id, {
                        source: 'cron_exxe_guides',
                        includeInvoiceMetafield: false,
                    });
                    fulfilled++;
                    results.push({ ...base, status: 'fulfilled', guia: found.guia, shopifyFulfillmentId });
                }
            }
        } catch (error) {
            errors++;
            results.push({ ...base, error: error.message });
        } finally {
            // Marcar como revisada (éxito o error) para rotar
            await Order.updateOne(
                { _id: order._id },
                { $set: { exxeGuideCheckedAt: new Date() } },
                { timestamps: false }
            ).catch((e) => console.error('Error marcando exxeGuideCheckedAt:', e.message));
        }

        // Respetar rate limit de Shopify
        await sleep(500);
    }

    return { totalPending, processed, stoppedByBudget, fulfilled, notFound, errors, results };
}
