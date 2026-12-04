/**
 * Normaliza Fulfillment.trackingCompany al nombre canónico del diccionario de transportadoras.
 *
 * Uso:
 *   node scripts/normalize-carriers.js           (dry-run)
 *   node scripts/normalize-carriers.js --apply   (aplica cambios)
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import mongoose from 'mongoose';
import { connectDB } from '../lib/mongodb.js';
import { canonicalCarrierName, getCarrierDictionary } from '../lib/carriers.js';
import Fulfillment from '../models/Fulfillment.js';

async function run() {
    const apply = process.argv.includes('--apply');

    await connectDB();
    const dict = await getCarrierDictionary();
    const groups = await Fulfillment.aggregate([
        { $group: { _id: '$trackingCompany', count: { $sum: 1 } } },
    ]);

    let affected = 0;
    let modified = 0;
    for (const { _id, count } of groups) {
        if (!_id) continue;
        const canon = canonicalCarrierName(_id, dict);
        if (canon === _id) continue;
        console.log(`"${_id}" -> "${canon}" (${count})`);
        affected += count;
        if (apply) {
            const res = await Fulfillment.updateMany(
                { trackingCompany: _id },
                { $set: { trackingCompany: canon } }
            );
            modified += res.modifiedCount;
        }
    }

    console.log(`Total afectados: ${affected}`);
    if (apply) console.log(`Modificados: ${modified}`);
    else console.log('Dry-run. Usar --apply para aplicar.');

    await mongoose.disconnect();
}

run().catch((err) => {
    console.error('❌ Error en normalize-carriers:', err);
    process.exit(1);
});
