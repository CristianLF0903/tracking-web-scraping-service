/**
 * Migración de órdenes desde Shopify a MongoDB a partir de un .txt con IDs.
 * Reutiliza syncOrderFromShopify (Order + Fulfillments + Events) con source 'migration'.
 *
 * Formato del archivo: un ID por línea (numérico o gid://shopify/Order/<id>).
 * Se aceptan también IDs separados por coma, punto y coma o espacios.
 * Líneas vacías y que empiecen con # se ignoran.
 *
 * Las notificaciones de WhatsApp se desactivan siempre durante la migración
 * para no escribir a clientes por órdenes históricas.
 *
 * Uso:
 *   node scripts/sync-orders-from-file.js --file=ruta/ordenes.txt [--dry-run] [--skip-existing] [--delay=300]
 *
 * Opciones:
 *   --dry-run        Solo lee y valida los IDs; no consulta Shopify ni escribe en la BD.
 *   --skip-existing  Omite órdenes que ya existen en la colección Order (útil para reanudar).
 *   --delay=<ms>     Pausa entre órdenes para no saturar la API de Shopify (por defecto 300).
 *
 * Los IDs que fallen se escriben en <archivo>.failed.txt para reintentarlos con --file.
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

// Nunca notificar a clientes por órdenes históricas.
process.env.WHATSAPP_NOTIFICATIONS_ENABLED = 'false';

import fs from 'node:fs';
import mongoose from 'mongoose';
import { connectDB } from '../lib/mongodb.js';
import { normalizeShopifyId } from '../lib/carriers.js';
import Order from '../models/Order.js';
import { syncOrderFromShopify } from '../services/orderSync.js';

function getArg(name) {
    const prefix = `--${name}=`;
    const match = process.argv.find((arg) => arg.startsWith(prefix));
    return match ? match.slice(prefix.length) : null;
}

function hasFlag(name) {
    return process.argv.includes(`--${name}`);
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseOrderIds(text) {
    const ids = [];
    const invalid = [];
    const seen = new Set();

    for (const rawLine of String(text).split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;

        for (const token of line.split(/[\s,;]+/)) {
            if (!token) continue;
            const id = normalizeShopifyId(token.replace(/^["']|["']$/g, ''));
            if (!/^\d+$/.test(id)) {
                invalid.push(token);
                continue;
            }
            if (seen.has(id)) continue;
            seen.add(id);
            ids.push(id);
        }
    }

    return { ids, invalid };
}

async function run() {
    const filePath = getArg('file');
    if (!filePath) {
        console.error(
            'Uso: node scripts/sync-orders-from-file.js --file=<ruta.txt> [--dry-run] [--skip-existing] [--delay=300]'
        );
        process.exit(1);
    }

    const dryRun = hasFlag('dry-run');
    const skipExisting = hasFlag('skip-existing');
    const delayMs = Number(getArg('delay') ?? 300);

    const { ids, invalid } = parseOrderIds(fs.readFileSync(filePath, 'utf8'));
    console.log(`📄 ${ids.length} IDs únicos válidos en ${filePath}`);
    if (invalid.length) {
        console.warn(`⚠️ ${invalid.length} valores inválidos omitidos (ej. notación científica): ${invalid.slice(0, 10).join(', ')}`);
    }
    if (dryRun) {
        console.log('🧪 --dry-run: no se consulta Shopify ni se escribe en la BD.');
        return;
    }

    await connectDB();

    let pending = ids;
    if (skipExisting) {
        const existing = await Order.find({ _id: { $in: ids } }).select('_id').lean();
        const existingSet = new Set(existing.map((o) => String(o._id)));
        pending = ids.filter((id) => !existingSet.has(id));
        console.log(`⏭️ ${existingSet.size} ya existen en la BD; quedan ${pending.length} por sincronizar.`);
    }

    const counts = { synced: 0, ignored: 0, failed: 0 };
    const failed = [];

    for (let i = 0; i < pending.length; i++) {
        const orderId = pending[i];
        const prefix = `[${i + 1}/${pending.length}] ${orderId}`;
        try {
            const result = await syncOrderFromShopify(orderId, { source: 'migration' });
            if (result.ignored) {
                counts.ignored++;
                console.log(`${prefix} ↷ ignorada (${result.reason})`);
            } else {
                counts.synced++;
                console.log(
                    `${prefix} ✅ ${result.order?.name || ''} · ${result.fulfillments.length} fulfillments · ${result.eventsCreated.length} eventos`
                );
            }
        } catch (err) {
            counts.failed++;
            failed.push(orderId);
            console.error(`${prefix} ❌ ${err.message}`);
        }

        if (delayMs > 0 && i < pending.length - 1) await sleep(delayMs);
    }

    if (failed.length) {
        const failedPath = `${filePath}.failed.txt`;
        fs.writeFileSync(failedPath, failed.join('\n') + '\n');
        console.log(`📝 IDs fallidos guardados en ${failedPath}`);
    }

    console.log(
        `\n🏁 Listo. Sincronizadas: ${counts.synced} · Ignoradas: ${counts.ignored} · Fallidas: ${counts.failed}`
    );
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
    run()
        .catch((err) => {
            console.error('❌ Error en la migración:', err);
            process.exitCode = 1;
        })
        .finally(() => mongoose.disconnect());
}
