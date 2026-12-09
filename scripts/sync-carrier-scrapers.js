/**
 * Sincroniza Carrier.scraperKey y Carrier.name con DEFAULT_CARRIERS y
 * reclasifica los Fulfillments activos de las transportadoras cambiadas.
 *
 * Uso:
 *   node scripts/sync-carrier-scrapers.js --dry-run   (solo reporta)
 *   node scripts/sync-carrier-scrapers.js             (aplica cambios)
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import mongoose from 'mongoose';
import { connectDB } from '../lib/mongodb.js';
import { DEFAULT_CARRIERS } from '../lib/carriers.js';
import Carrier from '../models/Carrier.js';
import Fulfillment from '../models/Fulfillment.js';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Regex tolerante a tildes y espacios: 'Inter Rapidísimo' -> /inter\s*rap[ií]d[ií]s[ií]mo/i
function nameRegex(name) {
    const base = String(name)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .map(escapeRegex)
        .join('\\s*');
    const tildes = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú' };
    return new RegExp(base.replace(/[aeiou]/g, (v) => `[${v}${tildes[v]}]`), 'i');
}

async function run() {
    const dryRun = process.argv.includes('--dry-run');

    await connectDB();
    let changed = 0;
    let renamed = 0;
    let reset = 0;

    for (const def of DEFAULT_CARRIERS) {
        const doc = await Carrier.findOne({ key: def.key }).lean();
        if (!doc) {
            console.log(`[omitido] ${def.name} (${def.key}): no existe en BD (usar seed:carriers)`);
            continue;
        }
        const actual = doc.scraperKey || null;
        const nuevo = def.scraperKey || null;
        const nameChanged = doc.name !== def.name;
        if (nameChanged) {
            console.log(`[name] ${def.key}: ${doc.name} -> ${def.name}`);
            renamed++;
            if (!dryRun) await Carrier.updateOne({ _id: doc._id }, { $set: { name: def.name } });
        }
        if (actual === nuevo) continue;

        console.log(`[scraperKey] ${def.name} (${def.key}): ${actual} -> ${nuevo}`);
        changed++;

        // Fulfillments activos "sin scraper" de esta transportadora: se reclasifican en el próximo tracking-sync.
        const filtro = {
            status: { $ne: 'Entregado' },
            $or: [
                // Sin scraper de esta transportadora
                {
                    trackingGroup: 'none',
                    $or: [
                        { trackingCompany: nameRegex(def.name) },
                        { trackingUrl: new RegExp(escapeRegex(def.domain), 'i') },
                    ],
                },
                // Clasificados con la clave anterior (ej. 'solexapp' -> 'exxe')
                ...(actual ? [{ trackingCarrierKey: actual }] : []),
            ],
        };
        const count = await Fulfillment.countDocuments(filtro);
        console.log(`    fulfillments a reclasificar: ${count}`);
        reset += count;

        if (!dryRun) {
            await Carrier.updateOne({ _id: doc._id }, { $set: { scraperKey: nuevo } });
            await Fulfillment.updateMany(filtro, { $set: { trackingGroup: null, trackingCarrierKey: null } }, { timestamps: false });
        }
    }

    console.log(`Nombres cambiados: ${renamed}. Transportadoras cambiadas: ${changed}. Fulfillments reclasificados: ${reset}.`);
    if (dryRun) console.log('Dry-run: sin escrituras.');

    await mongoose.disconnect();
}

run().catch((err) => {
    console.error('Error en sync-carrier-scrapers:', err.message);
    process.exit(1);
});
