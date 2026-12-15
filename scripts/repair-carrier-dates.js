/**
 * Repara Fulfillment.lastCarrierUpdateAt guardado con día/mes invertidos
 * (scrapers de envia, servientrega y haceb devuelven dd/mm/yyyy que se parseó como mm/dd).
 * No modifica updatedAt.
 *
 * Uso:
 *   node scripts/repair-carrier-dates.js --dry-run                         (solo reporta)
 *   node scripts/repair-carrier-dates.js                                   (aplica cambios)
 *   node scripts/repair-carrier-dates.js --carriers=envia,servientrega     (limita transportadoras)
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import mongoose from 'mongoose';
import { connectDB } from '../lib/mongodb.js';
import Fulfillment from '../models/Fulfillment.js';
import { repairSwappedDate } from '../utils/carrierDate.js';

const DEFAULT_KEYS = ['envia', 'servientrega', 'haceb'];
const BATCH_SIZE = 500;
const MAX_SAMPLES = 10;

function parseCarriers() {
    const arg = process.argv.find((a) => a.startsWith('--carriers='));
    if (!arg) return DEFAULT_KEYS;
    const keys = arg.slice('--carriers='.length).split(',').map((s) => s.trim()).filter(Boolean);
    return keys.length ? keys : DEFAULT_KEYS;
}

async function run() {
    const dryRun = process.argv.includes('--dry-run');
    const carriers = parseCarriers();
    const now = new Date();

    await connectDB();

    const stats = Object.fromEntries(carriers.map((k) => [k, { scanned: 0, fixable: 0, skipped: 0, samples: [] }]));
    let ops = [];
    let written = 0;

    const flush = async () => {
        if (!ops.length) return;
        // Colección nativa: no toca updatedAt
        const res = await Fulfillment.collection.bulkWrite(ops, { ordered: false });
        written += res.modifiedCount ?? 0;
        ops = [];
    };

    const cursor = Fulfillment.find({
        trackingCarrierKey: { $in: carriers },
        lastCarrierUpdateAt: { $ne: null },
    })
        .select('_id trackingCarrierKey trackingNumber lastCarrierUpdateAt fulfillmentCreatedAt createdAt updatedAt')
        .lean()
        .cursor();

    for await (const doc of cursor) {
        const s = stats[doc.trackingCarrierKey];
        if (!s) continue;
        s.scanned++;
        const ref = doc.fulfillmentCreatedAt || doc.createdAt;
        const fixed = repairSwappedDate(doc.lastCarrierUpdateAt, ref, now, doc.updatedAt);
        if (!fixed) {
            s.skipped++;
            continue;
        }
        s.fixable++;
        if (s.samples.length < MAX_SAMPLES) {
            s.samples.push([doc.trackingNumber, new Date(doc.lastCarrierUpdateAt).toISOString(), fixed.toISOString()]);
        }
        if (!dryRun) {
            ops.push({ updateOne: { filter: { _id: doc._id }, update: { $set: { lastCarrierUpdateAt: fixed } } } });
            if (ops.length >= BATCH_SIZE) await flush();
        }
    }
    if (!dryRun) await flush();

    let total = { scanned: 0, fixable: 0, skipped: 0 };
    for (const key of carriers) {
        const s = stats[key];
        console.log(`[${key}] escaneados: ${s.scanned}, corregibles: ${s.fixable}, omitidos: ${s.skipped}`);
        for (const [tn, oldIso, newIso] of s.samples) console.log(`    ${tn}: ${oldIso} -> ${newIso}`);
        total.scanned += s.scanned;
        total.fixable += s.fixable;
        total.skipped += s.skipped;
    }
    console.log(`Total: escaneados ${total.scanned}, corregibles ${total.fixable}, omitidos ${total.skipped}.`);
    if (!dryRun) console.log(`Documentos actualizados: ${written}.`);
    if (dryRun) console.log('Dry-run: sin escrituras.');

    await mongoose.disconnect();
}

run().catch((err) => {
    console.error('Error en repair-carrier-dates:', err.message);
    process.exit(1);
});
