import Fulfillment from '../models/Fulfillment.js';
import Order from '../models/Order.js';
import * as defaultShopifyClient from '../lib/shopify.js';
import { getTrackingCompany } from '../lib/carriers.js';
import { isAccessDeniedError } from '../lib/shopify.js';
import { buscarGuiaPorFactura } from './exxe.js';
import { syncOrderFromShopify } from './orderSync.js';

export const EXXE_TAG = 'exxe-logistica';
export const DEFAULT_EXXE_DELIVERY_PROFILES = ['Herrajes y Ferreteria'];

/**
 * Perfiles de envío que despacha Exxe (env EXXE_DELIVERY_PROFILES, separados por coma).
 * Cada entrada puede ser nombre del perfil o gid / id numérico.
 */
export function parseExxeDeliveryProfiles(raw = process.env.EXXE_DELIVERY_PROFILES) {
    const list = String(raw || '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
    return list.length > 0 ? list : [...DEFAULT_EXXE_DELIVERY_PROFILES];
}

function normalizeName(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
}

function profileMatches(profile, entry) {
    if (!profile) return false;
    const gid = String(profile.id || '');
    const trimmed = String(entry).trim();
    if (gid && (trimmed === gid || (/^\d+$/.test(trimmed) && gid.endsWith(`/${trimmed}`)))) return true;
    return !!profile.name && normalizeName(profile.name) === normalizeName(trimmed);
}

/**
 * Un FO es de Exxe si no es pickup y alguna línea pertenece a un perfil configurado.
 */
export function isExxeFulfillmentOrder(fo, profiles) {
    if (fo?.deliveryMethod?.methodType === 'PICK_UP') return false;
    const lines = Array.isArray(fo?.lineItems?.nodes) ? fo.lineItems.nodes : [];
    return lines.some((line) => {
        const profile = line?.lineItem?.variant?.deliveryProfile;
        return (profiles || []).some((entry) => profileMatches(profile, entry));
    });
}

export function selectExxeFulfillmentOrders(fos, profiles) {
    return (fos || []).filter((fo) => isExxeFulfillmentOrder(fo, profiles));
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Decide qué FulfillmentOrders despachar con Exxe.
 * profilesAvailable=false: no se pudo leer el perfil (sin scope); solo se despacha si hay un único envío abierto.
 * Devuelve { fos, status }: 'fulfill' | 'no_open_fulfillment_orders' | 'no_exxe_profile' | 'profile_unavailable'.
 */
export function chooseExxeFulfillmentOrders({ openFos, profiles, profilesAvailable }) {
    const shippingFos = (openFos || []).filter((f) => f?.deliveryMethod?.methodType !== 'PICK_UP');
    if (shippingFos.length === 0) return { fos: [], status: 'no_open_fulfillment_orders' };
    if (profilesAvailable) {
        const fos = selectExxeFulfillmentOrders(openFos, profiles);
        return fos.length > 0 ? { fos, status: 'fulfill' } : { fos: [], status: 'no_exxe_profile' };
    }
    if (shippingFos.length === 1) return { fos: shippingFos, status: 'fulfill' };
    return { fos: [], status: 'profile_unavailable' };
}

/**
 * Busca órdenes con tag exxe-logistica, facturadas y sin guía; consulta Exxe por factura
 * y crea el fulfillment en Shopify con la guía.
 * Solo se despachan los FulfillmentOrders cuyo perfil de envío esté en EXXE_DELIVERY_PROFILES
 * (por defecto "Herrajes y Ferreteria"); en órdenes mixtas el resto de perfiles no se toca.
 */
export async function runExxeGuidesSync({
    budgetMs,
    limit = 40,
    shopifyClient = defaultShopifyClient,
    exxe = { buscarGuiaPorFactura },
    profiles = parseExxeDeliveryProfiles(),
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
    let skippedProfile = 0;
    let errors = 0;
    let stoppedByBudget = false;
    // null = nunca se consultó; false = sin permiso para leer deliveryProfile (modo respaldo)
    let profilesAvailable = null;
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
                let openFos;
                if (typeof shopifyClient.getOpenFulfillmentOrdersWithProfiles === 'function' && profilesAvailable !== false) {
                    try {
                        openFos = await shopifyClient.getOpenFulfillmentOrdersWithProfiles(order._id);
                        profilesAvailable = true;
                    } catch (e) {
                        if (!isAccessDeniedError(e)) throw e;
                        console.warn('Sin permiso para leer deliveryProfile (read_shipping); modo respaldo');
                        profilesAvailable = false;
                    }
                } else {
                    profilesAvailable = false;
                }
                if (!openFos) openFos = await shopifyClient.getOpenFulfillmentOrders(order._id);

                const { fos, status } = chooseExxeFulfillmentOrders({ openFos, profiles, profilesAvailable });

                if (status === 'no_open_fulfillment_orders') {
                    // Nada que despachar: solo reflejar el estado actual de Shopify
                    await syncOrderFromShopify(order._id, {
                        source: 'cron_exxe_guides',
                        includeInvoiceMetafield: false,
                    });
                    results.push({ ...base, status: 'no_open_fulfillment_orders', guia: found.guia });
                } else if (status !== 'fulfill') {
                    // Hay envíos abiertos pero ninguno es de un perfil de Exxe (o no se puede saber): no despachar
                    skippedProfile++;
                    results.push({ ...base, status, guia: found.guia });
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

    return { totalPending, processed, stoppedByBudget, fulfilled, notFound, skippedProfile, profilesAvailable, errors, results };
}
