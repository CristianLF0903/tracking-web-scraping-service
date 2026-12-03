import mongoose from 'mongoose';

// Mensajes entrantes de WhatsApp y su respuesta automática (dedupe de reintentos de Meta).
const inboundMessageSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true }, // wamid del mensaje entrante
        from: { type: String, required: true, index: true }, // wa_id del cliente
        type: { type: String, default: '' },
        receivedAt: { type: Date, default: Date.now },
        replyStatus: {
            type: String,
            enum: ['pending', 'sent', 'failed', 'skipped'],
            default: 'pending',
        },
        skipReason: { type: String },
        repliedAt: { type: Date },
        replyWaMessageId: { type: String },
        lastError: { type: String },
    },
    {
        timestamps: true,
        versionKey: false,
    }
);

inboundMessageSchema.index({ from: 1, replyStatus: 1, repliedAt: -1 }); // cooldown por cliente
inboundMessageSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 }); // TTL 30 días

const InboundMessage =
    mongoose.models.InboundMessage ||
    mongoose.model('InboundMessage', inboundMessageSchema, 'whatsapp_inbound');

export default InboundMessage;
