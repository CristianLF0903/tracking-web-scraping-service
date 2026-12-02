/**
 * Siembra el diccionario de transportadoras (colección `carriers`).
 * No sobrescribe documentos existentes ($setOnInsert): las ediciones manuales en Atlas se conservan.
 *
 * Uso: npm run seed:carriers
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import mongoose from 'mongoose';
import { connectDB } from '../lib/mongodb.js';
import { DEFAULT_CARRIERS } from '../lib/carriers.js';
import Carrier from '../models/Carrier.js';

async function run() {
    await connectDB();
    const ops = DEFAULT_CARRIERS.map((c) => ({
        updateOne: {
            filter: { key: c.key },
            update: { $setOnInsert: c },
            upsert: true,
        },
    }));
    const res = await Carrier.bulkWrite(ops, { ordered: false });
    const inserted = res.upsertedCount || 0;
    console.log(`Transportadoras: ${inserted} insertadas, ${DEFAULT_CARRIERS.length - inserted} ya existentes.`);
}

run()
    .catch((err) => {
        console.error('Error sembrando transportadoras:', err.message);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
