import { Router } from 'express';
import Fulfillment from '../models/Fulfillment.js';
import Order from '../models/Order.js';
import { updateFulfillmentStatus } from '../services/orderSync.js';

const router = Router();

// ─── GET /api/fulfillments ────────────────────────────────────────────────────
// Lista fulfillments filtrados por estado (ej. ?status=Enviado,En camino) junto con los datos de su orden.
router.get('/', async (req, res) => {
    try {
        const { status, trackingNumber } = req.query;
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 500);
        const skip = (page - 1) * limit;

        const query = {};
        if (status) {
            const statuses = String(status)
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
            if (statuses.length > 0) {
                query.status = { $in: statuses };
            }
        }

        if (trackingNumber) {
            query.trackingNumber = String(trackingNumber).trim();
        }

        const [total, fulfillments] = await Promise.all([
            Fulfillment.countDocuments(query),
            Fulfillment.find(query)
                .sort({ updatedAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
        ]);

        const orderIds = [...new Set(fulfillments.map((f) => f.orderId))];
        const orders = orderIds.length
            ? await Order.find({ _id: { $in: orderIds } })
                  .select('orderNumber channel invoiceNumber customer shippingAddress')
                  .lean()
            : [];
        const orderMap = new Map(orders.map((o) => [o._id, o]));

        const data = fulfillments.map((f) => ({
            ...f,
            order: orderMap.get(f.orderId) || null,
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
        console.error('Error en GET /api/fulfillments:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── PATCH /api/fulfillments/:fulfillmentId/status ────────────────────────────
// Actualiza el estado de un fulfillment (Enviado | En camino | Entregado | Novedad) y registra el evento.
router.patch('/:fulfillmentId/status', async (req, res) => {
    const { fulfillmentId } = req.params;
    const { status, lastCarrierUpdateAt, estadoOriginal, source, metadata, notifications } =
        req.body || {};

    if (!status) {
        return res.status(400).json({
            success: false,
            message: 'El campo "status" es requerido.',
        });
    }

    try {
        const result = await updateFulfillmentStatus(fulfillmentId, {
            status,
            lastCarrierUpdateAt,
            estadoOriginal,
            source: source || 'scraper',
            metadata: metadata || {},
        });

        if (notifications && typeof notifications === 'object') {
            const allowedFlags = ['preparing', 'shipped', 'inTransit', 'delivered', 'novelty'];
            let changed = false;
            for (const key of allowedFlags) {
                if (typeof notifications[key] === 'boolean') {
                    result.fulfillment.notifications[key] = notifications[key];
                    changed = true;
                }
            }
            if (changed) {
                await result.fulfillment.save();
            }
        }

        return res.json({
            success: true,
            data: {
                fulfillment: result.fulfillment,
                statusChanged: result.statusChanged,
                previousStatus: result.previousStatus,
                event: result.event,
                shopifySync: result.shopifySync,
            },
        });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        console.error(
            `Error en PATCH /api/fulfillments/${fulfillmentId}/status:`,
            error.message
        );
        return res.status(statusCode).json({ success: false, message: error.message });
    }
});

export default router;
