import mongoose from 'mongoose';

export const EVENT_TYPES = [
    'ORDER_CREATED',
    'ORDER_UPDATED',
    'INVOICE_UPDATED',
    'FULFILLMENT_CREATED',
    'FULFILLMENT_UPDATED',
    'STATUS_CHANGED',
    'NOTIFICATION_SENT',
    'NOTIFICATION_FAILED',
];

export const EVENT_SOURCES = [
    'shopify_flow',
    'cron_fulfillments',
    'cron_invoices',
    'cron_tracking',
    'cron_notifications',
    'cron_exxe_guides',
    'scraper',
    'manual',
    'migration',
];

const eventSchema = new mongoose.Schema(
    {
        orderId: { type: String, ref: 'Order', required: true, index: true },
        fulfillmentId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Fulfillment',
            default: null,
            index: true,
        },
        type: {
            type: String,
            enum: EVENT_TYPES,
            required: true,
            index: true,
        },
        field: { type: String, default: '' },
        previousValue: { type: mongoose.Schema.Types.Mixed, default: null },
        newValue: { type: mongoose.Schema.Types.Mixed, default: null },
        source: {
            type: String,
            enum: EVENT_SOURCES,
            required: true,
        },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        occurredAt: { type: Date, default: Date.now, index: true },
    },
    {
        versionKey: false,
    }
);

eventSchema.index({ orderId: 1, occurredAt: -1 });
eventSchema.index({ fulfillmentId: 1, occurredAt: -1 });

const Event = mongoose.models.Event || mongoose.model('Event', eventSchema);

export default Event;
