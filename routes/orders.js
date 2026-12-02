import { Router } from 'express';
import Order from '../models/Order.js';
import Fulfillment from '../models/Fulfillment.js';
import Event from '../models/Event.js';
import { normalizeShopifyId } from '../lib/carriers.js';
import { syncOrderFromShopify } from '../services/orderSync.js';
import { enqueueNotification, dispatchByKey, dedupeKeyFor } from '../services/notifications.js';

const router = Router();

// ─── POST /api/orders/receive ─────────────────────────────────────────────────
// Recibe un orderId desde Shopify Flow (creación o fulfillment), consulta Shopify API y guarda en MongoDB.
router.post('/receive', async (req, res) => {
    const rawOrderId = req.body?.orderId ?? req.body?.order_id ?? req.body?.id;

    if (!rawOrderId) {
        return res.status(400).json({
            success: false,
            message: 'Se requiere "orderId" (o "id") en el cuerpo de la petición.',
        });
    }

    try {
        const result = await syncOrderFromShopify(rawOrderId, { source: 'shopify_flow' });

        if (result.ignored) {
            return res.status(200).json({ success: true, ignored: true, reason: result.reason });
        }

        // Notificación de pago: nunca debe romper la respuesta
        let notification;
        try {
            if (result.order?.cancelledAt) {
                notification = { skipped: 'cancelled' };
            } else if (result.order?.financialStatus === 'paid') {
                const orderId = String(result.order._id ?? result.order.id ?? normalizeShopifyId(rawOrderId));
                const enq = await enqueueNotification({ trigger: 'paid', orderId });
                const sent = await dispatchByKey(dedupeKeyFor({ trigger: 'paid', orderId }), { timeoutMs: 8000 });
                notification = { enqueue: enq, dispatch: sent };
            } else {
                notification = { skipped: 'not_paid' };
            }
        } catch (e) {
            console.error('Error notificando pago:', e.message);
            notification = { error: e.message };
        }

        return res.status(200).json({
            success: true,
            data: {
                order: result.order,
                fulfillments: result.fulfillments,
                eventsCreatedCount: result.eventsCreated.length,
                notification,
            },
        });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        console.error(`Error en POST /api/orders/receive (${rawOrderId}):`, error.message);
        return res.status(statusCode).json({
            success: false,
            message: error.message,
        });
    }
});

// ─── GET /api/orders ──────────────────────────────────────────────────────────
// Lista órdenes con filtros opcionales (status de fulfillment, factura, canal, fechas, paginación).
router.get('/', async (req, res) => {
    try {
        const {
            status,
            invoiceStatus,
            channel,
            orderNumber,
            document,
            from,
            to,
        } = req.query;

        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
        const skip = (page - 1) * limit;

        const orderQuery = {};

        if (channel && ['pedidos_online', 'omnicanalidad'].includes(String(channel))) {
            orderQuery.channel = String(channel);
        }

        if (req.query.deliveryMethod && ['shipping', 'pickup'].includes(String(req.query.deliveryMethod))) {
            orderQuery.deliveryMethod = String(req.query.deliveryMethod);
        }

        if (invoiceStatus === 'sin_facturar') {
            orderQuery.invoiceNumber = 'Sin facturar';
        } else if (invoiceStatus === 'facturado') {
            orderQuery.invoiceNumber = { $ne: 'Sin facturar' };
        }

        if (orderNumber) {
            const cleanNum = String(orderNumber).trim().replace(/^#/, '');
            orderQuery.orderNumber = { $regex: cleanNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
        }

        if (document) {
            orderQuery['customer.document'] = String(document).trim();
        }

        if (from || to) {
            orderQuery.shopifyCreatedAt = {};
            if (from) orderQuery.shopifyCreatedAt.$gte = new Date(String(from));
            if (to) orderQuery.shopifyCreatedAt.$lte = new Date(String(to));
        }

        if (status) {
            const statuses = String(status)
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
            if (statuses.length > 0) {
                const matchingOrderIds = await Fulfillment.distinct('orderId', {
                    status: { $in: statuses },
                });
                orderQuery._id = { $in: matchingOrderIds };
            }
        }

        const [total, orders] = await Promise.all([
            Order.countDocuments(orderQuery),
            Order.find(orderQuery)
                .sort({ shopifyCreatedAt: -1, createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
        ]);

        const orderIds = orders.map((o) => o._id);
        const fulfillments = orderIds.length
            ? await Fulfillment.find({ orderId: { $in: orderIds } })
                  .sort({ createdAt: 1 })
                  .lean()
            : [];

        const fulfillmentsByOrder = new Map();
        for (const f of fulfillments) {
            if (!fulfillmentsByOrder.has(f.orderId)) {
                fulfillmentsByOrder.set(f.orderId, []);
            }
            fulfillmentsByOrder.get(f.orderId).push(f);
        }

        const data = orders.map((o) => ({
            ...o,
            fulfillments: fulfillmentsByOrder.get(o._id) || [],
        }));

        return res.json({
            success: true,
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit) || 1,
            },
            data,
        });
    } catch (error) {
        console.error('Error en GET /api/orders:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/orders/:orderId ─────────────────────────────────────────────────
// Retorna una orden específica, todos sus fulfillments y su historial de eventos.
router.get('/:orderId', async (req, res) => {
    const orderId = normalizeShopifyId(req.params.orderId);

    try {
        const [order, fulfillments, events] = await Promise.all([
            Order.findById(orderId).lean(),
            Fulfillment.find({ orderId }).sort({ createdAt: 1 }).lean(),
            Event.find({ orderId }).sort({ occurredAt: 1 }).lean(),
        ]);

        if (!order) {
            return res.status(404).json({
                success: false,
                message: `Orden ${orderId} no encontrada.`,
            });
        }

        return res.json({
            success: true,
            data: {
                ...order,
                fulfillments,
                events,
            },
        });
    } catch (error) {
        console.error(`Error en GET /api/orders/${orderId}:`, error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/orders/:orderId/fulfillments ────────────────────────────────────
router.get('/:orderId/fulfillments', async (req, res) => {
    const orderId = normalizeShopifyId(req.params.orderId);

    try {
        const orderExists = await Order.exists({ _id: orderId });
        if (!orderExists) {
            return res.status(404).json({
                success: false,
                message: `Orden ${orderId} no encontrada.`,
            });
        }

        const fulfillments = await Fulfillment.find({ orderId }).sort({ createdAt: 1 }).lean();
        return res.json({ success: true, total: fulfillments.length, data: fulfillments });
    } catch (error) {
        console.error(`Error en GET /api/orders/${orderId}/fulfillments:`, error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/orders/:orderId/events ──────────────────────────────────────────
router.get('/:orderId/events', async (req, res) => {
    const orderId = normalizeShopifyId(req.params.orderId);
    const sortDir = req.query.order === 'desc' ? -1 : 1;

    try {
        const orderExists = await Order.exists({ _id: orderId });
        if (!orderExists) {
            return res.status(404).json({
                success: false,
                message: `Orden ${orderId} no encontrada.`,
            });
        }

        const filter = { orderId };
        if (req.query.type) {
            filter.type = String(req.query.type).trim();
        }

        const events = await Event.find(filter).sort({ occurredAt: sortDir }).lean();
        return res.json({ success: true, total: events.length, data: events });
    } catch (error) {
        console.error(`Error en GET /api/orders/${orderId}/events:`, error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── POST /api/orders/:orderId/sync ───────────────────────────────────────────
// Sincronización manual forzada de orden, factura y fulfillments desde Shopify.
router.post('/:orderId/sync', async (req, res) => {
    const orderId = normalizeShopifyId(req.params.orderId);

    try {
        const result = await syncOrderFromShopify(orderId, { source: 'manual' });
        return res.json({
            success: true,
            data: {
                order: result.order,
                fulfillments: result.fulfillments,
                eventsCreatedCount: result.eventsCreated.length,
            },
        });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        console.error(`Error en POST /api/orders/${orderId}/sync:`, error.message);
        return res.status(statusCode).json({ success: false, message: error.message });
    }
});

export default router;
