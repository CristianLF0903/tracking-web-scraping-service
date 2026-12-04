/**
 * Script de migración histórica para la hoja "shipments" (CSV).
 * IMPORTANTE: Exportar _order_id y _fulfillment_id desde Google Sheets como texto plano
 * para evitar truncamiento por notación científica (ej. 7.21478E+12).
 *
 * Uso:
 *   node scripts/migrate-shipments.js --file=ruta/shipments.csv
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import mongoose from 'mongoose';
import { connectDB } from '../lib/mongodb.js';
import { normalizeName, normalizePhone, toTitleCase, normalizeCarrierName } from '../lib/carriers.js';
import { recordEvent } from '../lib/events.js';
import Order from '../models/Order.js';
import Fulfillment, { FULFILLMENT_STATUSES } from '../models/Fulfillment.js';
import { parseDelimitedFile, parseFlexibleDate, parseProductsJson } from './lib/parseDelimited.js';

function getArg(name) {
    const prefix = `--${name}=`;
    const match = process.argv.find((arg) => arg.startsWith(prefix));
    return match ? match.slice(prefix.length) : null;
}

async function run() {
    const filePath = getArg('file');
    if (!filePath) {
        console.error('Uso: node scripts/migrate-shipments.js --file=<ruta_shipments.csv>');
        process.exit(1);
    }

    await connectDB();
    const rows = parseDelimitedFile(filePath, ',');
    console.log(`📄 Leídos ${rows.length} registros de ${filePath}`);

    let ordersUpserted = 0;
    let fulfillmentsCreated = 0;
    let skipped = 0;

    for (const row of rows) {
        const orderId = String(row._order_id || '').trim();
        if (!orderId || /e\+/i.test(orderId)) {
            console.warn(`⚠️ Fila omitida por _order_id inválido o en notación científica: "${orderId}" (orden ${row._order_name || 'N/A'})`);
            skipped++;
            continue;
        }

        const rawFulId = String(row._fulfillment_id || '').trim();
        if (rawFulId && /e\+/i.test(rawFulId)) {
            console.warn(`⚠️ Fila omitida por _fulfillment_id en notación científica: "${rawFulId}" (orden ${row._order_name || orderId})`);
            skipped++;
            continue;
        }

        const products = parseProductsJson(row._products);
        const firstName = normalizeName(row._customer_first_name || '');
        const lastName = normalizeName(row._customer_last_name || '');
        const phone = normalizePhone(row._customer_phone || '');

        const existingOrder = await Order.findById(orderId);
        if (!existingOrder) {
            await Order.create({
                _id: orderId,
                orderNumber: String(row._order_name || `#${orderId}`).trim(),
                shopifyCreatedAt: parseFlexibleDate(row._created_at),
                customer: {
                    name: [firstName, lastName].filter(Boolean).join(' '),
                    firstName,
                    lastName,
                    phone,
                    email: row._customer_email || '',
                },
                shippingAddress: {
                    address1: row._customer_address1 || '',
                    address2: row._customer_address2 || '',
                    city: toTitleCase(row._customer_city || ''),
                    province: row._customer_province || '',
                },
                products,
            });
            ordersUpserted++;
        } else {
            existingOrder.shippingAddress = {
                address1: row._customer_address1 || existingOrder.shippingAddress?.address1 || '',
                address2: row._customer_address2 || existingOrder.shippingAddress?.address2 || '',
                city: toTitleCase(row._customer_city || '') || existingOrder.shippingAddress?.city || '',
                province: row._customer_province || existingOrder.shippingAddress?.province || '',
                country: existingOrder.shippingAddress?.country || '',
            };
            if (!existingOrder.customer?.firstName && firstName) existingOrder.customer.firstName = firstName;
            if (!existingOrder.customer?.lastName && lastName) existingOrder.customer.lastName = lastName;
            if (!existingOrder.customer?.phone && phone) existingOrder.customer.phone = phone;
            await existingOrder.save();
        }

        // Algunos registros históricos concatenaban múltiples IDs separados por coma
        const fulIds = rawFulId ? rawFulId.split(',').map((s) => s.trim()).filter(Boolean) : [null];
        const rawStatus = String(row._fulfillment_status || 'Enviado').trim();
        const status = FULFILLMENT_STATUSES.includes(rawStatus) ? rawStatus : 'Enviado';
        const trackingNumber = String(row._tracking_number || '').replace(/^'/, '').trim();
        const fulfillmentCreatedAt = parseFlexibleDate(row._fulfillment_created_at);
        const lastCarrierUpdateAt = parseFlexibleDate(row._update_at);
        const trackingCompany = await normalizeCarrierName(row._tracking_company);

        for (const sfId of fulIds) {
            const existingFul = sfId
                ? await Fulfillment.findOne({ shopifyFulfillmentId: sfId })
                : await Fulfillment.findOne({ orderId, trackingNumber });

            if (existingFul) continue;

            const createdFul = await Fulfillment.create({
                orderId,
                shopifyFulfillmentId: sfId,
                status,
                trackingCompany,
                trackingNumber,
                trackingUrl: row._tracking_url || '',
                products,
                fulfillmentCreatedAt,
                lastCarrierUpdateAt,
            });
            fulfillmentsCreated++;

            await recordEvent({
                orderId,
                fulfillmentId: createdFul._id,
                type: 'FULFILLMENT_CREATED',
                field: 'status',
                previousValue: null,
                newValue: status,
                source: 'migration',
                metadata: { trackingNumber, trackingCompany },
                occurredAt: fulfillmentCreatedAt || new Date(),
            });
        }
    }

    console.log(
        `✅ Migración shipments finalizada -> Órdenes creadas: ${ordersUpserted}, Fulfillments creados: ${fulfillmentsCreated}, Omitidas: ${skipped}`
    );
    await mongoose.disconnect();
}

run().catch((err) => {
    console.error('❌ Error en migrate-shipments:', err);
    process.exit(1);
});
