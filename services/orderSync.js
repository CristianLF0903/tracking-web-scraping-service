import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Fulfillment, { FULFILLMENT_STATUSES } from '../models/Fulfillment.js';
import { recordEvent } from '../lib/events.js';
import {
    getTrackingCompany,
    normalizeCarrierName,
    normalizeName,
    normalizePhone,
    normalizeShopifyId,
    toTitleCase,
} from '../lib/carriers.js';
import * as defaultShopifyClient from '../lib/shopify.js';
import { enqueueNotification, triggersForTransition } from './notifications.js';

function parseTags(rawTags) {
    if (Array.isArray(rawTags)) {
        return rawTags.map((t) => String(t).trim()).filter(Boolean);
    }
    if (typeof rawTags === 'string') {
        return rawTags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean);
    }
    return [];
}

function isServiceOnlyFulfillment(fulfillment) {
    const lineItems = Array.isArray(fulfillment?.line_items) ? fulfillment.line_items : [];
    return (
        lineItems.length > 0 &&
        lineItems.every((li) => String(li?.name || '').toLowerCase().includes('servicio'))
    );
}

function buildProductLookup(enrichedProducts) {
    const byVariant = new Map();
    const byProduct = new Map();
    for (const p of enrichedProducts) {
        if (p.variantId) byVariant.set(p.variantId, p);
        if (p.productId && !byProduct.has(p.productId)) byProduct.set(p.productId, p);
    }
    return { byVariant, byProduct };
}

function mapFulfillmentLineItems(lineItems = [], lookup) {
    return lineItems.map((li) => {
        const productId = li?.product_id != null ? String(li.product_id) : '';
        const variantId = li?.variant_id != null ? String(li.variant_id) : '';
        const enriched =
            (variantId && lookup.byVariant.get(variantId)) ||
            (productId && lookup.byProduct.get(productId)) ||
            null;

        return {
            productId,
            variantId,
            name: li?.name || enriched?.name || '',
            sku: li?.sku || enriched?.sku || '',
            barcode: enriched?.barcode || '',
            vendor: li?.vendor || enriched?.vendor || '',
            quantity: Number(li?.quantity ?? li?.current_quantity ?? 0),
            urlImg: enriched?.urlImg || '',
        };
    });
}

async function extractFulfillmentTracking(sf) {
    const tNums = Array.isArray(sf?.tracking_numbers) ? sf.tracking_numbers : [];
    const tUrls = Array.isArray(sf?.tracking_urls) ? sf.tracking_urls : [];
    const trackingNumber = String(sf?.tracking_number || tNums[0] || '').trim();
    const trackingUrl = String(sf?.tracking_url || tUrls[0] || '').trim();
    const trackingCompany =
        (await getTrackingCompany(trackingUrl)) || (await normalizeCarrierName(sf?.tracking_company));
    const hasCompleteGuide = Boolean(trackingNumber && trackingUrl && trackingCompany);

    return {
        trackingNumber,
        trackingUrl,
        trackingCompany,
        hasCompleteGuide,
    };
}

/**
 * Sincroniza una orden completa desde Shopify hacia MongoDB Atlas (Order + N Fulfillments + Events).
 */
export async function syncOrderFromShopify(
    rawOrderId,
    { source = 'shopify_flow', shopifyClient = defaultShopifyClient, includeInvoiceMetafield = true } = {}
) {
    const orderId = normalizeShopifyId(rawOrderId);
    if (!orderId) {
        const err = new Error('El campo "orderId" es requerido.');
        err.statusCode = 400;
        throw err;
    }

    const shopifyOrder = await shopifyClient.getOrderById(orderId);
    if (!shopifyOrder) {
        const err = new Error(`Orden ${orderId} no encontrada en Shopify.`);
        err.statusCode = 404;
        throw err;
    }

    let orderDoc = await Order.findById(orderId);

    // Cancelación de una orden nunca almacenada (ni pagada ni despachada): no crear nada.
    if (shopifyOrder.cancelled_at && !orderDoc) {
        return { ignored: true, reason: 'cancelled_not_stored', order: null, fulfillments: [] };
    }

    const invoiceNumber = includeInvoiceMetafield
        ? await shopifyClient.getOrderInvoiceMetafield(orderId)
        : null;

    const tags = parseTags(shopifyOrder.tags);
    const channel = tags.some((t) => t.toLowerCase() === 'omnicanalidad')
        ? 'omnicanalidad'
        : 'pedidos_online';

    const products = await shopifyClient.enrichOrderProducts(shopifyOrder.line_items || []);
    const productLookup = buildProductLookup(products);

    const billing = shopifyOrder.billing_address || {};
    const shipping = shopifyOrder.shipping_address || {};

    let deliveryMethod = 'shipping';
    let deliveryLookupFailed = false;
    try {
        const dm = await shopifyClient.getOrderDeliveryMethod(orderId);
        if (dm === 'pickup' || dm === 'shipping') deliveryMethod = dm;
    } catch (err) {
        deliveryLookupFailed = true;
        console.warn(`No se pudo obtener deliveryMethod de la orden ${orderId}: ${err.message}`);
        // Conservar el valor almacenado; solo una orden nueva usa 'shipping' por defecto.
        const stored = await Order.findById(orderId).select('deliveryMethod').lean();
        if (stored?.deliveryMethod === 'pickup' || stored?.deliveryMethod === 'shipping') {
            deliveryMethod = stored.deliveryMethod;
        }
    }
    const isPickup = deliveryMethod === 'pickup';

    const orderPayload = {
        orderNumber: shopifyOrder.name || `#${orderId}`,
        channel,
        deliveryMethod,
        financialStatus: shopifyOrder.financial_status || '',
        total: Number(shopifyOrder.total_price_set?.shop_money?.amount ?? shopifyOrder.total_price ?? 0),
        discount: Number(
            shopifyOrder.total_discounts_set?.shop_money?.amount ?? shopifyOrder.total_discounts ?? 0
        ),
        shopifyCreatedAt: shopifyOrder.created_at ? new Date(shopifyOrder.created_at) : null,
        customer: {
            name:
                billing.name ||
                [shipping.first_name, shipping.last_name].filter(Boolean).join(' ').trim(),
            firstName: normalizeName(shipping.first_name || billing.first_name || ''),
            lastName: normalizeName(shipping.last_name || billing.last_name || ''),
            document: billing.company || '',
            phone: normalizePhone(shipping.phone || billing.phone || shopifyOrder.phone || ''),
            email: shopifyOrder.email || '',
        },
        billingAddress: {
            address1: billing.address1 || '',
            address2: billing.address2 || '',
            city: toTitleCase(billing.city || ''),
            province: billing.province || '',
            country: billing.country || '',
        },
        shippingAddress: {
            address1: shipping.address1 || '',
            address2: shipping.address2 || '',
            city: toTitleCase(shipping.city || ''),
            province: shipping.province || '',
            country: shipping.country || '',
        },
        payment: {
            method: Array.isArray(shopifyOrder.payment_gateway_names)
                ? shopifyOrder.payment_gateway_names[0] || ''
                : '',
            processedAt: shopifyOrder.processed_at ? new Date(shopifyOrder.processed_at) : null,
        },
        products,
        tags,
        note: String(shopifyOrder.note || '').trim(),
        cancelledAt: shopifyOrder.cancelled_at ? new Date(shopifyOrder.cancelled_at) : null,
    };

    const eventsCreated = [];
    if (!orderDoc) {
        const initialInvoice = invoiceNumber || 'Sin facturar';
        orderDoc = await Order.create({
            _id: orderId,
            ...orderPayload,
            invoiceNumber: initialInvoice,
            invoicedAt: initialInvoice !== 'Sin facturar' ? new Date() : null,
        });

        eventsCreated.push(
            await recordEvent({
                orderId,
                type: 'ORDER_CREATED',
                newValue: {
                    orderNumber: orderDoc.orderNumber,
                    channel: orderDoc.channel,
                    total: orderDoc.total,
                },
                source,
            })
        );

        if (initialInvoice !== 'Sin facturar') {
            eventsCreated.push(
                await recordEvent({
                    orderId,
                    type: 'INVOICE_UPDATED',
                    field: 'invoiceNumber',
                    previousValue: 'Sin facturar',
                    newValue: initialInvoice,
                    source,
                })
            );
            await enqueueNotification({ trigger: 'invoice', orderId });
        }
    } else {
        const prevInvoice = orderDoc.invoiceNumber;
        const prevDeliveryMethod = orderDoc.deliveryMethod || 'shipping';
        const prevCancelledAt = orderDoc.cancelledAt || null;
        Object.assign(orderDoc, orderPayload);

        if (!prevCancelledAt && orderPayload.cancelledAt) {
            eventsCreated.push(
                await recordEvent({
                    orderId,
                    type: 'ORDER_UPDATED',
                    field: 'cancelledAt',
                    previousValue: null,
                    newValue: orderPayload.cancelledAt,
                    source,
                })
            );
        }

        if (!deliveryLookupFailed && prevDeliveryMethod !== deliveryMethod) {
            eventsCreated.push(
                await recordEvent({
                    orderId,
                    type: 'ORDER_UPDATED',
                    field: 'deliveryMethod',
                    previousValue: prevDeliveryMethod,
                    newValue: deliveryMethod,
                    source,
                })
            );
        }

        if (
            invoiceNumber &&
            invoiceNumber !== 'Sin facturar' &&
            invoiceNumber !== prevInvoice
        ) {
            orderDoc.invoiceNumber = invoiceNumber;
            orderDoc.invoicedAt = orderDoc.invoicedAt || new Date();
            eventsCreated.push(
                await recordEvent({
                    orderId,
                    type: 'INVOICE_UPDATED',
                    field: 'invoiceNumber',
                    previousValue: prevInvoice,
                    newValue: invoiceNumber,
                    source,
                })
            );
            await enqueueNotification({ trigger: 'invoice', orderId });
        }

        await orderDoc.save();
    }

    // Procesar fulfillments (soporta 0 -> "Preparando", o 1..N fulfillments físicos)
    const rawFulfillments = Array.isArray(shopifyOrder.fulfillments)
        ? shopifyOrder.fulfillments
        : [];
    const physicalFulfillments = rawFulfillments.filter(
        (f) => f && f.status !== 'cancelled' && !isServiceOnlyFulfillment(f)
    );

    const existingFuls = await Fulfillment.find({ orderId }).sort({ createdAt: 1 });

    if (physicalFulfillments.length === 0) {
        if (isPickup) {
            // Retiro en tienda: sin placeholder "Preparando". Eliminar los previos.
            // Si la consulta falla no se toca nada.
            const placeholders = deliveryLookupFailed
                ? []
                : existingFuls.filter((f) => f.shopifyFulfillmentId === null && f.status === 'Preparando');
            for (const ph of placeholders) {
                await Fulfillment.deleteOne({ _id: ph._id });
                eventsCreated.push(
                    await recordEvent({
                        orderId,
                        fulfillmentId: ph._id,
                        type: 'FULFILLMENT_UPDATED',
                        field: 'deliveryMethod',
                        previousValue: 'shipping',
                        newValue: 'pickup',
                        source,
                        metadata: { removed: true, reason: 'pickup_order' },
                    })
                );
            }
        } else if (existingFuls.length === 0) {
            const pendingFul = await Fulfillment.create({
                orderId,
                shopifyFulfillmentId: null,
                status: 'Preparando',
                products,
            });

            eventsCreated.push(
                await recordEvent({
                    orderId,
                    fulfillmentId: pendingFul._id,
                    type: 'FULFILLMENT_CREATED',
                    field: 'status',
                    previousValue: null,
                    newValue: 'Preparando',
                    source,
                    metadata: { pending: true },
                })
            );
        }
    } else {
        let placeholder = existingFuls.find((f) => f.shopifyFulfillmentId === null) || null;

        for (const sf of physicalFulfillments) {
            const sfId = String(sf.id);
            const tracking = await extractFulfillmentTracking(sf);
            const targetStatus = tracking.hasCompleteGuide ? 'Enviado' : 'Preparando';
            const fulProducts = mapFulfillmentLineItems(sf.line_items || [], productLookup);
            const fulCreatedAt = sf.created_at ? new Date(sf.created_at) : null;

            const existingReal = existingFuls.find((f) => f.shopifyFulfillmentId === sfId);

            if (existingReal) {
                const prevStatus = existingReal.status;
                const prevTracking = existingReal.trackingNumber;

                existingReal.trackingCompany = tracking.trackingCompany || existingReal.trackingCompany;
                existingReal.trackingNumber = tracking.trackingNumber || existingReal.trackingNumber;
                existingReal.trackingUrl = tracking.trackingUrl || existingReal.trackingUrl;
                existingReal.fulfillmentCreatedAt = fulCreatedAt || existingReal.fulfillmentCreatedAt;
                if (fulProducts.length > 0) existingReal.products = fulProducts;

                const shouldAdvanceToShipped =
                    existingReal.status === 'Preparando' && tracking.hasCompleteGuide;

                if (shouldAdvanceToShipped) {
                    existingReal.status = 'Enviado';
                }

                await existingReal.save();

                if (shouldAdvanceToShipped) {
                    eventsCreated.push(
                        await recordEvent({
                            orderId,
                            fulfillmentId: existingReal._id,
                            type: 'STATUS_CHANGED',
                            field: 'status',
                            previousValue: prevStatus,
                            newValue: 'Enviado',
                            source,
                            metadata: {
                                shopifyFulfillmentId: sfId,
                                trackingNumber: existingReal.trackingNumber,
                                trackingCompany: existingReal.trackingCompany,
                            },
                        })
                    );
                    await enqueueNotification({
                        trigger: 'shipped',
                        orderId,
                        fulfillmentId: existingReal._id,
                    });
                } else if (prevTracking !== existingReal.trackingNumber) {
                    eventsCreated.push(
                        await recordEvent({
                            orderId,
                            fulfillmentId: existingReal._id,
                            type: 'FULFILLMENT_UPDATED',
                            field: 'trackingNumber',
                            previousValue: prevTracking,
                            newValue: existingReal.trackingNumber,
                            source,
                            metadata: { shopifyFulfillmentId: sfId },
                        })
                    );
                }
            } else if (placeholder) {
                const prevStatus = placeholder.status;

                placeholder.shopifyFulfillmentId = sfId;
                placeholder.trackingCompany = tracking.trackingCompany;
                placeholder.trackingNumber = tracking.trackingNumber;
                placeholder.trackingUrl = tracking.trackingUrl;
                placeholder.fulfillmentCreatedAt = fulCreatedAt;
                if (fulProducts.length > 0) placeholder.products = fulProducts;
                placeholder.status = targetStatus;

                await placeholder.save();

                eventsCreated.push(
                    await recordEvent({
                        orderId,
                        fulfillmentId: placeholder._id,
                        type: 'FULFILLMENT_UPDATED',
                        field: 'shopifyFulfillmentId',
                        previousValue: null,
                        newValue: sfId,
                        source,
                        metadata: {
                            trackingNumber: tracking.trackingNumber,
                            trackingCompany: tracking.trackingCompany,
                        },
                    })
                );

                if (prevStatus !== targetStatus) {
                    eventsCreated.push(
                        await recordEvent({
                            orderId,
                            fulfillmentId: placeholder._id,
                            type: 'STATUS_CHANGED',
                            field: 'status',
                            previousValue: prevStatus,
                            newValue: targetStatus,
                            source,
                            metadata: { shopifyFulfillmentId: sfId },
                        })
                    );
                }

                if (targetStatus === 'Enviado') {
                    await enqueueNotification({
                        trigger: 'shipped',
                        orderId,
                        fulfillmentId: placeholder._id,
                    });
                }

                placeholder = null;
            } else {
                const createdFul = await Fulfillment.create({
                    orderId,
                    shopifyFulfillmentId: sfId,
                    status: targetStatus,
                    trackingCompany: tracking.trackingCompany,
                    trackingNumber: tracking.trackingNumber,
                    trackingUrl: tracking.trackingUrl,
                    products: fulProducts,
                    fulfillmentCreatedAt: fulCreatedAt,
                });

                eventsCreated.push(
                    await recordEvent({
                        orderId,
                        fulfillmentId: createdFul._id,
                        type: 'FULFILLMENT_CREATED',
                        field: 'status',
                        previousValue: null,
                        newValue: targetStatus,
                        source,
                        metadata: {
                            shopifyFulfillmentId: sfId,
                            trackingNumber: tracking.trackingNumber,
                            trackingCompany: tracking.trackingCompany,
                        },
                    })
                );

                if (targetStatus === 'Enviado') {
                    await enqueueNotification({
                        trigger: 'shipped',
                        orderId,
                        fulfillmentId: createdFul._id,
                    });
                }
            }
        }
    }

    const fulfillments = await Fulfillment.find({ orderId }).sort({ createdAt: 1 });

    return {
        order: orderDoc,
        fulfillments,
        eventsCreated,
    };
}

/**
 * Revisa y actualiza el metafield "factura" para una orden en estado "Sin facturar".
 */
export async function syncInvoiceForOrder(
    orderId,
    { source = 'cron_invoices', shopifyClient = defaultShopifyClient } = {}
) {
    const cleanId = normalizeShopifyId(orderId);
    const orderDoc = await Order.findById(cleanId);
    if (!orderDoc) {
        const err = new Error(`Orden ${cleanId} no encontrada en base de datos.`);
        err.statusCode = 404;
        throw err;
    }

    const invoiceNumber = await shopifyClient.getOrderInvoiceMetafield(cleanId);
    if (!invoiceNumber || invoiceNumber === 'Sin facturar' || invoiceNumber === orderDoc.invoiceNumber) {
        return { orderId: cleanId, updated: false, invoiceNumber: orderDoc.invoiceNumber };
    }

    const previousValue = orderDoc.invoiceNumber;
    orderDoc.invoiceNumber = invoiceNumber;
    orderDoc.invoicedAt = new Date();
    await orderDoc.save();

    const event = await recordEvent({
        orderId: cleanId,
        type: 'INVOICE_UPDATED',
        field: 'invoiceNumber',
        previousValue,
        newValue: invoiceNumber,
        source,
    });
    await enqueueNotification({ trigger: 'invoice', orderId: cleanId });

    return { orderId: cleanId, updated: true, previousValue, invoiceNumber, event };
}

/**
 * Actualiza el estado de un fulfillment (Enviado | En camino | Entregado | Novedad) y registra el evento.
 */
export async function updateFulfillmentStatus(
    fulfillmentIdentifier,
    { status, lastCarrierUpdateAt = null, estadoOriginal = '', source = 'scraper', metadata = {} }
) {
    if (!FULFILLMENT_STATUSES.includes(status)) {
        const err = new Error(
            `Estado inválido "${status}". Valores permitidos: ${FULFILLMENT_STATUSES.join(', ')}`
        );
        err.statusCode = 400;
        throw err;
    }

    const query = /^[a-f0-9]{24}$/i.test(String(fulfillmentIdentifier))
        ? { _id: String(fulfillmentIdentifier) }
        : { shopifyFulfillmentId: normalizeShopifyId(fulfillmentIdentifier) };

    const fulfillment = await Fulfillment.findOne(query);
    if (!fulfillment) {
        const err = new Error(`Fulfillment ${fulfillmentIdentifier} no encontrado.`);
        err.statusCode = 404;
        throw err;
    }

    const previousStatus = fulfillment.status;
    const statusChanged = previousStatus !== status;

    let parsedUpdateAt = null;
    if (lastCarrierUpdateAt) {
        const parsedDate = new Date(lastCarrierUpdateAt);
        if (!Number.isNaN(parsedDate.getTime())) {
            parsedUpdateAt = parsedDate;
        }
    }

    let current = fulfillment;
    if (statusChanged) {
        // Transición atómica: solo gana quien encuentre el estado previo.
        const setFields = { status };
        if (parsedUpdateAt) setFields.lastCarrierUpdateAt = parsedUpdateAt;
        if (estadoOriginal) setFields.lastCarrierOriginalStatus = String(estadoOriginal);
        const updated = await Fulfillment.findOneAndUpdate(
            { _id: fulfillment._id, status: previousStatus },
            { $set: setFields, $inc: { noveltySeq: status === 'Novedad' ? 1 : 0 } },
            { returnDocument: 'after' }
        );
        if (!updated) {
            return {
                fulfillment,
                statusChanged: false,
                previousStatus,
                event: null,
                shopifySync: 'skipped',
                raced: true,
            };
        }
        current = updated;
    } else {
        current.status = status;
        if (parsedUpdateAt) current.lastCarrierUpdateAt = parsedUpdateAt;
        if (estadoOriginal) current.lastCarrierOriginalStatus = String(estadoOriginal);
        await current.save();
    }

    // Push a Shopify (best-effort): un fallo no revierte la BD ni falla la solicitud.
    let shopifySync = 'skipped';
    const shopifyEventStatus = defaultShopifyClient.mapStatusToShopifyEvent(status);
    if (statusChanged && current.shopifyFulfillmentId && shopifyEventStatus) {
        try {
            const happenedAtIso = current.lastCarrierUpdateAt
                ? new Date(current.lastCarrierUpdateAt).toISOString()
                : new Date().toISOString();
            await defaultShopifyClient.createFulfillmentEvent(
                current.shopifyFulfillmentId,
                shopifyEventStatus,
                happenedAtIso
            );
            shopifySync = 'ok';
        } catch (err) {
            shopifySync = `failed:${err.message}`;
            console.warn(
                `[orderSync] No se pudo enviar evento a Shopify (fulfillment ${current.shopifyFulfillmentId}): ${err.message}`
            );
        }
    }

    let event = null;
    if (statusChanged || estadoOriginal) {
        event = await recordEvent({
            orderId: current.orderId,
            fulfillmentId: current._id,
            type: statusChanged ? 'STATUS_CHANGED' : 'FULFILLMENT_UPDATED',
            field: 'status',
            previousValue: previousStatus,
            newValue: status,
            source,
            metadata: {
                ...metadata,
                estadoOriginal: estadoOriginal || undefined,
                trackingNumber: current.trackingNumber,
                trackingCompany: current.trackingCompany,
                shopifySync,
            },
        });
    }

    if (statusChanged) {
        for (const trigger of triggersForTransition(previousStatus, status)) {
            await enqueueNotification({
                trigger,
                orderId: current.orderId,
                fulfillmentId: current._id,
                noveltySeq: current.noveltySeq,
            });
        }
    }

    return { fulfillment: current, statusChanged, previousStatus, event, shopifySync };
}
