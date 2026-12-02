import mongoose from 'mongoose';
import { NOTIFICATION_TRIGGERS } from './Notification.js';

// Plantilla de WhatsApp por trigger (key = trigger de notificación).
const whatsappTemplateSchema = new mongoose.Schema(
    {
        key: { type: String, enum: NOTIFICATION_TRIGGERS, required: true, unique: true },
        name: { type: String, default: '' },
        language: { type: String, default: 'es_CO' },
        params: { type: [String], default: [] },
        enabled: { type: Boolean, default: false },
    },
    {
        timestamps: true,
        versionKey: false,
    }
);

const WhatsappTemplate =
    mongoose.models.WhatsappTemplate ||
    mongoose.model('WhatsappTemplate', whatsappTemplateSchema, 'whatsapp_templates');

export default WhatsappTemplate;
