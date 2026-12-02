/**
 * Script de migración histórica para hojas de Facturación ("Pedidos Online" y "Omnicanalidad").
 *
 * Uso:
 *   node scripts/migrate-billing.js --file=ruta/pedidos_online.tsv --channel=pedidos_online
 *   node scripts/migrate-billing.js --file=ruta/omnicanalidad.tsv --channel=omnicanalidad
 */
import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import mongoose from 'mongoose';
import { connectDB } from '../lib/mongodb.js';
import { normalizePhone, toTitleCase } from '../lib/carriers.js';
import { recordEvent } from '../lib/events.js';
import Order from '../models/Order.js';
import Event from '../models/Event.js';
import { parseDelimitedFile, parseFlexibleDate, parseProductsJson } from './lib/parseDelimited.js';

function getArg(name) {
    const prefix = `--${name}=`;
    const match = process.argv.find((arg) => arg.startsWith(prefix));
    return match ? match.slice(prefix.length) : null;
}

async function run() {
    const filePath = getArg('file');
    const channel = getArg('channel') || 'pedidos_online';

    if (!filePath) {
        console.error('Uso: node scripts/migrate-billing.js --file=<ruta_csv_o_tsv> [--channel=pedidos_online|omnicanalidad]');
        process.exit(1);
    }

    if (!['pedidos_online', 'omnicanalidad'].includes(channel)) {
        console.error('El parámetro --channel debe ser "pedidos_online" o "omnicanalidad".');
        process.exit(1);
    }

    await connectDB();
    const rows = parseDelimitedFile(filePath);
    console.log(`📄 Leídos ${rows.length} registros de ${filePath} (canal: ${channel})`);

    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const row of rows) {
        const orderId = String(row.pedido_id || '').trim();
        if (!orderId || /e\+/i.test(orderId)) {
            console.warn(`⚠️ Registro omitido por pedido_id inválido o en notación científica: "${orderId}"`);
            skipped++;
            continue;
        }

        const invoiceNumber = String(row.numero_factura || '').trim() || 'Sin facturar';
        const products = parseProductsJson(row.productos);
        const shopifyCreatedAt = parseFlexibleDate(row.fecha_creacion);
        const paymentProcessedAt = parseFlexibleDate(row.pago_fecha);

        const existing = await Order.findById(orderId);
        const payload = {
            orderNumber: String(row.pedido_numero || `#${orderId}`).trim(),
            channel,
            invoiceNumber,
            invoicedAt: invoiceNumber !== 'Sin facturar' ? (existing?.invoicedAt || new Date()) : null,
            total: Number(row.total) || 0,
            discount: Number(row.descuento) || 0,
            shopifyCreatedAt,
            customer: {
                name: row.cliente_nombre || '',
                firstName: existing?.customer?.firstName || '',
                lastName: existing?.customer?.lastName || '',
                document: row.cliente_documento || '',
                phone: normalizePhone(row.cliente_telefono || ''),
                email: row.cliente_email || '',
            },
            billingAddress: {
                address1: row.direccion_direccion1 || '',
                address2: row.direccion_direccion2 || '',
                city: toTitleCase(row.direccion_ciudad || ''),
                province: row.direccion_provincia || '',
                country: row.direccion_pais || '',
            },
            payment: {
                method: row.pago_metodo || '',
                processedAt: paymentProcessedAt,
            },
            products,
        };

        if (!existing) {
            await Order.create({ _id: orderId, ...payload });
            created++;

            await recordEvent({
                orderId,
                type: 'ORDER_CREATED',
                newValue: { orderNumber: payload.orderNumber, channel, total: payload.total },
                source: 'migration',
                occurredAt: shopifyCreatedAt || new Date(),
            });

            if (invoiceNumber !== 'Sin facturar') {
                await recordEvent({
                    orderId,
                    type: 'INVOICE_UPDATED',
                    field: 'invoiceNumber',
                    previousValue: 'Sin facturar',
                    newValue: invoiceNumber,
                    source: 'migration',
                    occurredAt: shopifyCreatedAt || new Date(),
                });
            }
        } else {
            Object.assign(existing, payload);
            await existing.save();
            updated++;

            const hasInvoiceEvent = await Event.exists({ orderId, type: 'INVOICE_UPDATED' });
            if (invoiceNumber !== 'Sin facturar' && !hasInvoiceEvent) {
                await recordEvent({
                    orderId,
                    type: 'INVOICE_UPDATED',
                    field: 'invoiceNumber',
                    previousValue: 'Sin facturar',
                    newValue: invoiceNumber,
                    source: 'migration',
                });
            }
        }
    }

    console.log(`✅ Migración billing finalizada -> Creadas: ${created}, Actualizadas: ${updated}, Omitidas: ${skipped}`);
    await mongoose.disconnect();
}

run().catch((err) => {
    console.error('❌ Error en migrate-billing:', err);
    process.exit(1);
});
