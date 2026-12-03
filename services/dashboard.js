import OrderModel from '../models/Order.js';
import FulfillmentModel from '../models/Fulfillment.js';
import EventModel from '../models/Event.js';
import NotificationModel from '../models/Notification.js';
import InboundMessageModel from '../models/InboundMessage.js';

const DAY_MS = 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;
const TZ = 'America/Bogota';
const TZ_OFFSET = '-05:00'; // Colombia no usa horario de verano
const MAX_RANGE_DAYS = 366;
const ACTIVE_STATUSES = ['Enviado', 'En camino', 'Novedad'];
const NO_CARRIER = 'Sin transportadora';

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const round = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? null : Number(v.toFixed(d)));
const pct = (a, b) => (b ? round((a / b) * 100) : null);

/**
 * Rango [from, to] en hora de Colombia. Por defecto: últimos 30 días.
 */
export function parseRange(query = {}, now = new Date()) {
    const to = isDay(query.to) ? new Date(`${query.to}T23:59:59.999${TZ_OFFSET}`) : now;
    const days = Math.min(Math.max(Number(query.days) || 30, 1), MAX_RANGE_DAYS);
    let from = isDay(query.from)
        ? new Date(`${query.from}T00:00:00.000${TZ_OFFSET}`)
        : new Date(to.getTime() - days * DAY_MS);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
        const err = new Error('Rango de fechas inválido.');
        err.statusCode = 400;
        throw err;
    }
    if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY_MS) {
        from = new Date(to.getTime() - MAX_RANGE_DAYS * DAY_MS);
    }
    const stuckDays = Math.min(Math.max(Number(query.stuckDays) || 5, 1), 60);
    const slaDays = Math.min(Math.max(Number(query.slaDays) || Number(process.env.DASHBOARD_SLA_DAYS) || 5, 1), 60);
    return { from, to, stuckDays, slaDays };
}

const carrierExpr = {
    $cond: [{ $gt: [{ $strLenCP: { $ifNull: ['$trackingCompany', ''] } }, 0] }, '$trackingCompany', NO_CARRIER],
};

// Días entre creación del fulfillment y la última actualización de la transportadora (= entrega)
const deliveryDaysExpr = {
    $cond: [
        {
            $and: [
                { $eq: ['$status', 'Entregado'] },
                { $ne: [{ $ifNull: ['$lastCarrierUpdateAt', null] }, null] },
                { $ne: [{ $ifNull: ['$fulfillmentCreatedAt', null] }, null] },
                { $gte: ['$lastCarrierUpdateAt', '$fulfillmentCreatedAt'] },
            ],
        },
        { $divide: [{ $subtract: ['$lastCarrierUpdateAt', '$fulfillmentCreatedAt'] }, DAY_MS] },
        null,
    ],
};

const orderLookup = [
    { $lookup: { from: 'orders', localField: 'orderId', foreignField: '_id', as: 'order' } },
    { $unwind: { path: '$order', preserveNullAndEmptyArrays: true } },
];

const listProjection = {
    _id: 1,
    orderId: 1,
    orderNumber: '$order.orderNumber',
    customer: '$order.customer.name',
    city: '$order.shippingAddress.city',
    status: 1,
    carrier: carrierExpr,
    trackingNumber: 1,
    trackingUrl: 1,
    estadoOriginal: '$lastCarrierOriginalStatus',
    fulfillmentCreatedAt: 1,
    lastCarrierUpdateAt: 1,
};

/**
 * KPIs del panel embebido. Todas las consultas corren en paralelo.
 */
export async function getDashboardMetrics(range, deps = {}) {
    const Order = deps.Order || OrderModel;
    const Fulfillment = deps.Fulfillment || FulfillmentModel;
    const Event = deps.Event || EventModel;
    const Notification = deps.Notification || NotificationModel;
    const InboundMessage = deps.InboundMessage || InboundMessageModel;

    const { from, to, stuckDays, slaDays } = range;
    const now = deps.now || new Date();
    const stuckCutoff = new Date(now.getTime() - stuckDays * DAY_MS);
    const orderMatch = { shopifyCreatedAt: { $gte: from, $lte: to }, cancelledAt: null };
    const shipMatch = { fulfillmentCreatedAt: { $gte: from, $lte: to } };
    const stuckMatch = {
        status: { $in: ACTIVE_STATUSES },
        $or: [
            { lastCarrierUpdateAt: { $lt: stuckCutoff } },
            { lastCarrierUpdateAt: null, fulfillmentCreatedAt: { $lt: stuckCutoff } },
        ],
    };

    const [
        ordersAgg,
        ordersByChannel,
        ordersDaily,
        statusAgg,
        statusNowAgg,
        carriersAgg,
        noveltyOpenCount,
        noveltyOpen,
        noveltyReasons,
        noveltyResolution,
        stuckCount,
        stuckByCarrier,
        stuckList,
        internalAgg,
        notificationsAgg,
        inboundAgg,
        provincesAgg,
        citiesAgg,
    ] = await Promise.all([
        Order.aggregate([
            { $match: orderMatch },
            {
                $group: {
                    _id: null,
                    orders: { $sum: 1 },
                    sales: { $sum: '$total' },
                    invoiced: { $sum: { $cond: [{ $ne: ['$invoiceNumber', 'Sin facturar'] }, 1, 0] } },
                    pickup: { $sum: { $cond: [{ $eq: ['$deliveryMethod', 'pickup'] }, 1, 0] } },
                },
            },
        ]),
        Order.aggregate([
            { $match: orderMatch },
            {
                $group: {
                    _id: '$channel',
                    orders: { $sum: 1 },
                    invoiced: { $sum: { $cond: [{ $ne: ['$invoiceNumber', 'Sin facturar'] }, 1, 0] } },
                },
            },
            { $sort: { orders: -1 } },
        ]),
        Order.aggregate([
            { $match: orderMatch },
            {
                $group: {
                    _id: { $dateToString: { format: '%Y-%m-%d', date: '$shopifyCreatedAt', timezone: TZ } },
                    orders: { $sum: 1 },
                    invoiced: { $sum: { $cond: [{ $ne: ['$invoiceNumber', 'Sin facturar'] }, 1, 0] } },
                },
            },
            { $sort: { _id: 1 } },
        ]),
        Fulfillment.aggregate([{ $match: shipMatch }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
        Fulfillment.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
        Fulfillment.aggregate([
            { $match: { ...shipMatch, trackingNumber: { $ne: '' } } },
            { $addFields: { carrier: carrierExpr, deliveryDays: deliveryDaysExpr } },
            {
                $group: {
                    _id: '$carrier',
                    shipments: { $sum: 1 },
                    delivered: { $sum: { $cond: [{ $eq: ['$status', 'Entregado'] }, 1, 0] } },
                    inProgress: { $sum: { $cond: [{ $in: ['$status', ['Enviado', 'En camino']] }, 1, 0] } },
                    noveltyNow: { $sum: { $cond: [{ $eq: ['$status', 'Novedad'] }, 1, 0] } },
                    withNovelty: { $sum: { $cond: [{ $gt: ['$noveltySeq', 0] }, 1, 0] } },
                    avgDeliveryDays: { $avg: '$deliveryDays' },
                    minDeliveryDays: { $min: '$deliveryDays' },
                    maxDeliveryDays: { $max: '$deliveryDays' },
                    measured: { $sum: { $cond: [{ $ne: ['$deliveryDays', null] }, 1, 0] } },
                    withinSla: {
                        $sum: {
                            $cond: [
                                { $and: [{ $ne: ['$deliveryDays', null] }, { $lte: ['$deliveryDays', slaDays] }] },
                                1,
                                0,
                            ],
                        },
                    },
                },
            },
            { $sort: { shipments: -1 } },
        ]),
        Fulfillment.countDocuments({ status: 'Novedad' }),
        Fulfillment.aggregate([
            { $match: { status: 'Novedad' } },
            { $sort: { lastCarrierUpdateAt: -1 } },
            { $limit: 50 },
            ...orderLookup,
            { $project: listProjection },
        ]),
        Event.aggregate([
            { $match: { type: 'STATUS_CHANGED', newValue: 'Novedad', occurredAt: { $gte: from, $lte: to } } },
            {
                $group: {
                    _id: { $ifNull: ['$metadata.estadoOriginal', 'Sin detalle'] },
                    count: { $sum: 1 },
                },
            },
            { $sort: { count: -1 } },
            { $limit: 10 },
        ]),
        Event.aggregate([
            {
                $match: {
                    type: 'STATUS_CHANGED',
                    previousValue: 'Novedad',
                    fulfillmentId: { $ne: null },
                    occurredAt: { $gte: from, $lte: to },
                },
            },
            {
                $lookup: {
                    from: 'events',
                    let: { f: '$fulfillmentId', t: '$occurredAt' },
                    pipeline: [
                        {
                            $match: {
                                $expr: {
                                    $and: [
                                        { $eq: ['$fulfillmentId', '$$f'] },
                                        { $eq: ['$type', 'STATUS_CHANGED'] },
                                        { $eq: ['$newValue', 'Novedad'] },
                                        { $lt: ['$occurredAt', '$$t'] },
                                    ],
                                },
                            },
                        },
                        { $sort: { occurredAt: -1 } },
                        { $limit: 1 },
                        { $project: { occurredAt: 1 } },
                    ],
                    as: 'start',
                },
            },
            { $unwind: '$start' },
            {
                $group: {
                    _id: null,
                    resolved: { $sum: 1 },
                    toDelivered: { $sum: { $cond: [{ $eq: ['$newValue', 'Entregado'] }, 1, 0] } },
                    avgHours: { $avg: { $divide: [{ $subtract: ['$occurredAt', '$start.occurredAt'] }, HOUR_MS] } },
                },
            },
        ]),
        Fulfillment.countDocuments(stuckMatch),
        Fulfillment.aggregate([
            { $match: stuckMatch },
            { $group: { _id: carrierExpr, count: { $sum: 1 } } },
            { $sort: { count: -1 } },
        ]),
        Fulfillment.aggregate([
            { $match: stuckMatch },
            { $sort: { lastCarrierUpdateAt: 1, fulfillmentCreatedAt: 1 } },
            { $limit: 50 },
            ...orderLookup,
            { $project: listProjection },
        ]),
        Order.aggregate([
            { $match: { ...orderMatch, deliveryMethod: 'shipping' } },
            {
                $lookup: {
                    from: 'fulfillments',
                    let: { o: '$_id' },
                    pipeline: [
                        {
                            $match: {
                                $expr: {
                                    $and: [
                                        { $eq: ['$orderId', '$$o'] },
                                        { $ne: ['$trackingNumber', ''] },
                                        { $ne: [{ $ifNull: ['$fulfillmentCreatedAt', null] }, null] },
                                    ],
                                },
                            },
                        },
                        { $group: { _id: null, first: { $min: '$fulfillmentCreatedAt' } } },
                    ],
                    as: 'ship',
                },
            },
            {
                $project: {
                    payToInvoice: {
                        $cond: [
                            {
                                $and: [
                                    { $ne: [{ $ifNull: ['$payment.processedAt', null] }, null] },
                                    { $ne: [{ $ifNull: ['$invoicedAt', null] }, null] },
                                    { $gte: ['$invoicedAt', '$payment.processedAt'] },
                                ],
                            },
                            { $divide: [{ $subtract: ['$invoicedAt', '$payment.processedAt'] }, HOUR_MS] },
                            null,
                        ],
                    },
                    invoiceToShip: {
                        $let: {
                            vars: { s: { $first: '$ship.first' } },
                            in: {
                                $cond: [
                                    {
                                        $and: [
                                            { $ne: [{ $ifNull: ['$$s', null] }, null] },
                                            { $ne: [{ $ifNull: ['$invoicedAt', null] }, null] },
                                            { $gte: ['$$s', '$invoicedAt'] },
                                        ],
                                    },
                                    { $divide: [{ $subtract: ['$$s', '$invoicedAt'] }, HOUR_MS] },
                                    null,
                                ],
                            },
                        },
                    },
                },
            },
            {
                $group: {
                    _id: null,
                    avgPayToInvoiceH: { $avg: '$payToInvoice' },
                    payToInvoiceN: { $sum: { $cond: [{ $ne: ['$payToInvoice', null] }, 1, 0] } },
                    avgInvoiceToShipH: { $avg: '$invoiceToShip' },
                    invoiceToShipN: { $sum: { $cond: [{ $ne: ['$invoiceToShip', null] }, 1, 0] } },
                },
            },
        ]),
        Notification.aggregate([
            { $match: { createdAt: { $gte: from, $lte: to } } },
            { $group: { _id: { trigger: '$trigger', status: '$status' }, count: { $sum: 1 } } },
        ]),
        InboundMessage.aggregate([
            { $match: { createdAt: { $gte: from, $lte: to } } },
            { $group: { _id: '$replyStatus', count: { $sum: 1 } } },
        ]),
        Order.aggregate([
            { $match: { ...orderMatch, deliveryMethod: 'shipping' } },
            { $group: { _id: { $ifNull: ['$shippingAddress.province', ''] }, orders: { $sum: 1 } } },
            { $sort: { orders: -1 } },
            { $limit: 10 },
        ]),
        Order.aggregate([
            { $match: { ...orderMatch, deliveryMethod: 'shipping' } },
            {
                $group: {
                    _id: {
                        city: { $ifNull: ['$shippingAddress.city', ''] },
                        province: { $ifNull: ['$shippingAddress.province', ''] },
                    },
                    orders: { $sum: 1 },
                },
            },
            { $sort: { orders: -1 } },
            { $limit: 10 },
        ]),
    ]);

    const o = ordersAgg[0] || { orders: 0, sales: 0, invoiced: 0, pickup: 0 };
    const statusMap = (rows) => Object.fromEntries(rows.map((r) => [r._id, r.count]));
    const shipStatus = statusMap(statusAgg);
    const shipments = Object.values(shipStatus).reduce((a, b) => a + b, 0);

    const carriers = carriersAgg.map((c) => ({
        carrier: c._id,
        shipments: c.shipments,
        delivered: c.delivered,
        inProgress: c.inProgress,
        noveltyNow: c.noveltyNow,
        noveltyRate: pct(c.withNovelty, c.shipments),
        avgDeliveryDays: round(c.avgDeliveryDays),
        minDeliveryDays: round(c.minDeliveryDays),
        maxDeliveryDays: round(c.maxDeliveryDays),
        slaRate: pct(c.withinSla, c.measured),
    }));
    const measured = carriersAgg.reduce((a, c) => a + c.measured, 0);
    const weightedDays = carriersAgg.reduce((a, c) => a + (c.avgDeliveryDays || 0) * c.measured, 0);
    const withinSla = carriersAgg.reduce((a, c) => a + c.withinSla, 0);

    const notif = {};
    for (const r of notificationsAgg) {
        const t = (notif[r._id.trigger] ||= { trigger: r._id.trigger });
        t[r._id.status] = r.count;
    }
    const notifTotals = notificationsAgg.reduce((acc, r) => {
        acc[r._id.status] = (acc[r._id.status] || 0) + r.count;
        return acc;
    }, {});

    const res = noveltyResolution[0];
    const internal = internalAgg[0] || {};

    return {
        range: { from, to, stuckDays, slaDays, timezone: TZ },
        summary: {
            orders: o.orders,
            sales: round(o.sales, 0),
            avgTicket: o.orders ? round(o.sales / o.orders, 0) : null,
            invoiced: o.invoiced,
            notInvoiced: o.orders - o.invoiced,
            invoicedRate: pct(o.invoiced, o.orders),
            pickup: o.pickup,
            shipments,
            delivered: shipStatus.Entregado || 0,
            deliveredRate: pct(shipStatus.Entregado || 0, shipments),
            avgDeliveryDays: measured ? round(weightedDays / measured) : null,
            slaRate: pct(withinSla, measured),
            noveltyOpen: noveltyOpenCount,
            stuck: stuckCount,
        },
        invoices: {
            byChannel: ordersByChannel.map((c) => ({
                channel: c._id,
                orders: c.orders,
                invoiced: c.invoiced,
                notInvoiced: c.orders - c.invoiced,
            })),
            daily: ordersDaily.map((d) => ({ day: d._id, orders: d.orders, invoiced: d.invoiced })),
        },
        shipmentsByStatus: shipStatus,
        shipmentsByStatusNow: statusMap(statusNowAgg),
        carriers,
        novelty: {
            open: noveltyOpenCount,
            list: noveltyOpen,
            reasons: noveltyReasons.map((r) => ({ reason: r._id, count: r.count })),
            resolved: res?.resolved || 0,
            resolvedToDelivered: res?.toDelivered || 0,
            avgResolutionHours: round(res?.avgHours),
        },
        stuck: {
            days: stuckDays,
            total: stuckCount,
            byCarrier: stuckByCarrier.map((r) => ({ carrier: r._id, count: r.count })),
            list: stuckList,
        },
        internalTimes: {
            avgPayToInvoiceHours: round(internal.avgPayToInvoiceH),
            payToInvoiceSample: internal.payToInvoiceN || 0,
            avgInvoiceToShipHours: round(internal.avgInvoiceToShipH),
            invoiceToShipSample: internal.invoiceToShipN || 0,
        },
        whatsapp: {
            totals: notifTotals,
            byTrigger: Object.values(notif),
            autoReplies: Object.fromEntries(inboundAgg.map((r) => [r._id, r.count])),
        },
        destinations: {
            provinces: provincesAgg.map((p) => ({ province: p._id || 'Sin dato', orders: p.orders })),
            cities: citiesAgg.map((c) => ({
                city: c._id.city || 'Sin dato',
                province: c._id.province,
                orders: c.orders,
            })),
        },
    };
}
