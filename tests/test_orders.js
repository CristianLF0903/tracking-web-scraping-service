import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import app from '../app.js';
import Order from '../models/Order.js';
import Fulfillment, { FULFILLMENT_STATUSES } from '../models/Fulfillment.js';
import Event, { EVENT_TYPES, EVENT_SOURCES } from '../models/Event.js';
import {
    getTrackingCompany,
    normalizeName,
    normalizePhone,
    normalizeShopifyId,
    toTitleCase,
} from '../lib/carriers.js';
import {
    parseDelimitedFile,
    parseFlexibleDate,
    parseProductsJson,
} from '../scripts/lib/parseDelimited.js';

async function testCarrierAndNormalizationHelpers() {
    assert.equal(await getTrackingCompany('https://www.coordinadora.com/rastrear/?guia=123'), 'Coordinadora');
    assert.equal(await getTrackingCompany('https://envia.co/'), 'Envia');
    assert.equal(await getTrackingCompany('https://servicioserp.com/utilidad/localizador/16'), 'Veloenvios');
    assert.equal(await getTrackingCompany('https://unknown-carrier.example.com'), null);

    assert.equal(normalizePhone('573152969704'), '3152969704');
    assert.equal(normalizePhone('+57 316-328-0545'), '3163280545');
    assert.equal(normalizePhone('3142985533'), '3142985533');

    assert.equal(normalizeName('  jOSE '), 'Jose');
    assert.equal(toTitleCase('santa marta'), 'Santa Marta');
    assert.equal(normalizeShopifyId('gid://shopify/Order/18992289087718'), '18992289087718');
    assert.equal(normalizeShopifyId('18992289087718'), '18992289087718');
}

async function testMongooseSchemas() {
    // Order válido
    const validOrder = new Order({
        _id: '18992289087718',
        orderNumber: '#1001120458',
        channel: 'pedidos_online',
        total: 559800,
    });
    await validOrder.validate();
    assert.equal(validOrder.invoiceNumber, 'Sin facturar');

    // deliveryMethod: default shipping, pickup válido, otro inválido
    assert.equal(validOrder.deliveryMethod, 'shipping');
    await new Order({ _id: '124', orderNumber: '#2', deliveryMethod: 'pickup' }).validate();
    await assert.rejects(() =>
        new Order({ _id: '125', orderNumber: '#3', deliveryMethod: 'otro' }).validate()
    );

    // Canal inválido
    const invalidChannelOrder = new Order({
        _id: '123',
        orderNumber: '#1',
        channel: 'otro',
    });
    await assert.rejects(() => invalidChannelOrder.validate());

    // Fulfillment estados (incluyendo Preparando y Novedad)
    for (const status of FULFILLMENT_STATUSES) {
        const ful = new Fulfillment({
            orderId: '18992289087718',
            status,
        });
        await ful.validate();
    }

    const invalidFul = new Fulfillment({
        orderId: '18992289087718',
        status: 'EstadoInvalido',
    });
    await assert.rejects(() => invalidFul.validate());

    // Event válido
    const ev = new Event({
        orderId: '18992289087718',
        type: EVENT_TYPES[2], // INVOICE_UPDATED
        field: 'invoiceNumber',
        previousValue: 'Sin facturar',
        newValue: '030 - 209227',
        source: EVENT_SOURCES[2], // cron_invoices
    });
    await ev.validate();
}

function testParsers() {
    const doubleEscaped =
        '"[{\\"product_id\\":\\"8708629561574\\",\\"name\\":\\"Taladro\\",\\"sku\\":\\"4513942-MP\\",\\"quantity\\":1,\\"url_img\\":\\"https://cdn.shopify.com/test.jpg\\"}]"';
    const parsedDouble = parseProductsJson(doubleEscaped);
    assert.equal(parsedDouble.length, 1);
    assert.equal(parsedDouble[0].productId, '8708629561574');
    assert.equal(parsedDouble[0].sku, '4513942-MP');

    const billingProducts = parseProductsJson(
        '[{"product_id":"9670636470502","name":"Mesa","quantity":2,"sku":"MLD7789-MP","vendor":"Virtual Muebles","url_img":"https://cdn.shopify.com/mesa.jpg"}]'
    );
    assert.equal(billingProducts.length, 1);
    assert.equal(billingProducts[0].vendor, 'Virtual Muebles');
    assert.equal(billingProducts[0].quantity, 2);

    assert.ok(parseFlexibleDate('25/08/2026') instanceof Date);
    assert.ok(parseFlexibleDate('2026-11-01T00:00:02-05:00') instanceof Date);
    assert.equal(parseFlexibleDate(''), null);

    // Prueba parseDelimitedFile con TSV temporal
    const tmpFile = path.join(os.tmpdir(), `test-billing-${Date.now()}.tsv`);
    fs.writeFileSync(
        tmpFile,
        'pedido_numero\tnumero_factura\tpedido_id\n#1001120458\t030 - 209227\t18992289087718\n',
        'utf8'
    );
    try {
        const records = parseDelimitedFile(tmpFile);
        assert.equal(records.length, 1);
        assert.equal(records[0].pedido_numero, '#1001120458');
        assert.equal(records[0].numero_factura, '030 - 209227');
        assert.equal(records[0].pedido_id, '18992289087718');
    } finally {
        fs.unlinkSync(tmpFile);
    }
}

async function testApiAuthAndCronGuards() {
    const prevEnv = {
        REQUIRE_AUTH: process.env.REQUIRE_AUTH,
        API_KEY_SHOPIFY_FLOW: process.env.API_KEY_SHOPIFY_FLOW,
        CRON_SECRET: process.env.CRON_SECRET,
        MONGODB_URI: process.env.MONGODB_URI,
    };

    process.env.REQUIRE_AUTH = 'true';
    process.env.API_KEY_SHOPIFY_FLOW = 'test-flow-key-123';
    process.env.CRON_SECRET = 'test-cron-secret-456';
    delete process.env.MONGODB_URI;

    const server = app.listen(0);
    const { port } = server.address();
    const baseUrl = `http://localhost:${port}`;

    try {
        // 1. Sin auth en /api/orders -> 401
        const resNoAuth = await fetch(`${baseUrl}/api/orders`);
        assert.equal(resNoAuth.status, 401);

        // 2. x-api-key inválida -> 401
        const resBadKey = await fetch(`${baseUrl}/api/orders/receive`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': 'wrong-key' },
            body: JSON.stringify({ orderId: '123' }),
        });
        assert.equal(resBadKey.status, 401);

        // 3. x-api-key válida pasa auth y llega a ensureDBConnection (503 sin MONGODB_URI)
        const resValidKey = await fetch(`${baseUrl}/api/orders/receive`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': 'test-flow-key-123' },
            body: JSON.stringify({ orderId: '123' }),
        });
        assert.equal(resValidKey.status, 503);

        // 4. Cron sin CRON_SECRET -> 401
        const resCronNoAuth = await fetch(`${baseUrl}/api/cron/complete-orders`);
        assert.equal(resCronNoAuth.status, 401);

        // 5. Cron con CRON_SECRET válido pasa auth y llega a ensureDBConnection (503 sin MONGODB_URI)
        const resCronValidAuth = await fetch(`${baseUrl}/api/cron/sync-invoices`, {
            headers: { Authorization: 'Bearer test-cron-secret-456' },
        });
        assert.equal(resCronValidAuth.status, 503);

        // 6. Health check sigue 200 OK sin BD ni auth
        const resHealth = await fetch(`${baseUrl}/health`);
        assert.equal(resHealth.status, 200);
    } finally {
        server.close();
        for (const [k, v] of Object.entries(prevEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
}

export async function testOrders() {
    console.log('🧪 Ejecutando pruebas de órdenes, esquemas MongoDB, parsers y auth...');
    await testCarrierAndNormalizationHelpers();
    console.log('✔ Helpers de transportadoras y normalización OK');
    await testMongooseSchemas();
    console.log('✔ Esquemas Mongoose (Order, Fulfillment, Event) OK');
    testParsers();
    console.log('✔ Parsers CSV/TSV y productos JSON OK');
    await testApiAuthAndCronGuards();
    console.log('✔ Middlewares x-api-key, CRON_SECRET y aislamiento /health OK');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    testOrders().catch((err) => {
        console.error('❌ Error en testOrders:', err);
        process.exit(1);
    });
}
