/**
 * Siembra las plantillas de WhatsApp (colección `whatsapp_templates`).
 * No sobrescribe documentos existentes ($setOnInsert): las ediciones manuales en Atlas se conservan.
 *
 * Uso: pnpm seed:whatsapp
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import mongoose from 'mongoose';
import { connectDB } from '../lib/mongodb.js';
import { DEFAULT_TEMPLATES } from '../lib/whatsapp.js';
import WhatsappTemplate from '../models/WhatsappTemplate.js';

async function run() {
    await connectDB();
    const entries = Object.entries(DEFAULT_TEMPLATES);
    const ops = entries.map(([key, tpl]) => ({
        updateOne: {
            filter: { key },
            update: { $setOnInsert: { key, ...tpl } },
            upsert: true,
        },
    }));
    const res = await WhatsappTemplate.bulkWrite(ops, { ordered: false });
    const inserted = res.upsertedCount || 0;
    console.log(`Plantillas WhatsApp: ${inserted} insertadas, ${entries.length - inserted} ya existentes.`);
}

run()
    .catch((err) => {
        console.error('Error sembrando plantillas WhatsApp:', err.message);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
