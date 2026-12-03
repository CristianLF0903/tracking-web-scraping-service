import mongoose from 'mongoose';

export const NOTIFICATION_TRIGGERS = [
    'paid',
    'invoice',
    'shipped',
    'in_transit',
    'novelty',
    'novelty_resolved',
    'delivered',
];

export const NOTIFICATION_STATUSES = [
    'pending',
    'sending',
    'sent',
    'failed',
    'skipped',
    'expired',
];

// Outbox de notificaciones WhatsApp: una fila por (orden/fulfillment, trigger, ocurrencia).
const notificationSchema = new mongoose.Schema(
    {
        dedupeKey: { type: String, required: true, unique: true },
        trigger: { type: String, enum: NOTIFICATION_TRIGGERS, required: true },
        orderId: { type: String, required: true, index: true },
        fulfillmentId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Fulfillment',
            default: null,
        },
        status: { type: String, enum: NOTIFICATION_STATUSES, default: 'pending' },
        attempts: { type: Number, default: 0 },
        nextAttemptAt: { type: Date, default: Date.now },
        lockedUntil: { type: Date, default: null }, // lock del worker mientras envía
        sentAt: { type: Date },
        lastError: { type: String },
        skipReason: { type: String },
        waMessageId: { type: String },
        to: { type: String },
        templateName: { type: String },
    },
    {
        timestamps: true,
        versionKey: false,
    }
);

notificationSchema.index({ createdAt: -1 }); // panel: rango por fecha
notificationSchema.index({ status: 1, nextAttemptAt: 1, createdAt: 1 }); // cron notifications: cola

const Notification =
    mongoose.models.Notification || mongoose.model('Notification', notificationSchema);

export default Notification;
