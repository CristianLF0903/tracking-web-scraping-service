import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { parseRange, toCsv, exportDataset, parseExportFilters, searchShipments, getShipmentHistory } from '../services/dashboard.js';
import { verifySessionToken, requireShopifySession } from '../middlewares/shopifySession.js';
import { renderDashboardPage } from '../views/dashboardPage.js';

const CLIENT_ID = 'client123';
const SECRET = 'secret456';
const SHOP = 'tienda.myshopify.com';

function sign(payload, secret = SECRET) {
    return jwt.sign(
        { iss: `https://${SHOP}/admin`, dest: `https://${SHOP}`, aud: CLIENT_ID, sub: '1', ...payload },
        secret,
        { algorithm: 'HS256', expiresIn: 60 }
    );
}

function testParseRange() {
    const now = new Date('2026-12-03T15:00:00Z');
    const def = parseRange({}, now);
    assert.equal(def.to.getTime(), now.getTime());
    assert.equal(def.from.getTime(), now.getTime() - 30 * 86400000);
    assert.equal(def.stuckDays, 5);

    const custom = parseRange({ from: '2026-11-01', to: '2026-11-30', stuckDays: '7', slaDays: '3' }, now);
    assert.equal(custom.from.toISOString(), '2026-11-01T05:00:00.000Z'); // 00:00 en Bogotá
    assert.equal(custom.to.toISOString(), '2026-12-01T04:59:59.999Z');
    assert.equal(custom.stuckDays, 7);
    assert.equal(custom.slaDays, 3);

    assert.throws(() => parseRange({ from: '2026-12-10', to: '2026-12-01' }, now), /Rango/);
    // Rango máximo: 366 días
    const long = parseRange({ from: '2020-01-01', to: '2026-11-30' }, now);
    assert.equal(Math.round((long.to - long.from) / 86400000), 366);
    // days fuera de límites
    assert.equal(parseRange({ days: '9999' }, now).from.getTime(), now.getTime() - 366 * 86400000);
}

function testSessionToken() {
    const opts = { clientId: CLIENT_ID, clientSecret: SECRET, shop: SHOP };
    assert.equal(verifySessionToken(sign({}), opts).dest, `https://${SHOP}`);
    assert.throws(() => verifySessionToken(sign({}, 'otro'), opts), /invalid signature/);
    assert.throws(() => verifySessionToken(sign({ aud: 'x' }), opts), /audience/);
    assert.throws(() => verifySessionToken(sign({ dest: 'https://otra.myshopify.com' }), opts), /dest/);
    const expired = jwt.sign({ dest: `https://${SHOP}`, aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) - 60 }, SECRET);
    assert.throws(() => verifySessionToken(expired, opts), /expired/);
}

function runMiddleware(header) {
    let status = 200;
    let nextCalled = false;
    const req = { get: (h) => (h.toLowerCase() === 'authorization' ? header : undefined) };
    const res = {
        status(s) {
            status = s;
            return this;
        },
        json() {
            return this;
        },
    };
    requireShopifySession(req, res, () => {
        nextCalled = true;
    });
    return { status, nextCalled, req };
}

function testMiddleware() {
    const prev = { id: process.env.SHOPIFY_CLIENT_ID, sec: process.env.SHOPIFY_CLIENT_SECRET, shop: process.env.SHOPIFY_STORE };
    process.env.SHOPIFY_CLIENT_ID = CLIENT_ID;
    process.env.SHOPIFY_CLIENT_SECRET = SECRET;
    process.env.SHOPIFY_STORE = SHOP;
    try {
        const ok = runMiddleware(`Bearer ${sign({})}`);
        assert.equal(ok.nextCalled, true);
        assert.equal(ok.req.shopifySession.aud, CLIENT_ID);
        assert.equal(runMiddleware(undefined).status, 401);
        assert.equal(runMiddleware('Bearer x.y.z').status, 401);
    } finally {
        for (const [k, v] of [['SHOPIFY_CLIENT_ID', prev.id], ['SHOPIFY_CLIENT_SECRET', prev.sec], ['SHOPIFY_STORE', prev.shop]]) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
}

function testCsv() {
    const csv = toCsv(
        [
            { label: 'Guía', value: (r) => r.g },
            { label: 'Detalle', value: (r) => r.d },
        ],
        [
            { g: 'A1', d: 'Dirección; errada' },
            { g: 'B"2', d: 'línea\nnueva' },
            { g: null, d: undefined },
            { g: 'C3', d: 'a\r\n\r\nb\tc' },
        ]
    );
    assert.equal(csv, '﻿Guía;Detalle\r\nA1;"Dirección; errada"\r\n"B""2";línea nueva\r\n;\r\nC3;a b c\r\n');
}

async function testHistoryValidation() {
    await assert.rejects(() => getShipmentHistory('nope'), (e) => e.statusCode === 400);
    await assert.rejects(() => exportDataset('otro', parseRange({})), (e) => e.statusCode === 400);
    assert.deepEqual(await searchShipments('ab'), []);
}

function testPage() {
    const html = renderDashboardPage({ apiKey: 'abc"<x>' });
    assert.match(html, /<meta name="shopify-api-key" content="abc&#34;&#60;x&#62;" \/>/);
    assert.match(html, /cdn\.shopify\.com\/shopifycloud\/app-bridge\.js/);
    assert.match(html, /\/api\/dashboard\/metrics/);
    assert.match(html, /id="billingDlg"/);
    assert.ok(html.indexOf('id="q"') !== -1 && html.indexOf('id="q"') < html.indexOf('id="preset"'), 'search before filters');
    assert.match(html, /getFullYear\(\)/);
    assert.match(html, /--p-accent/);
    assert.doesNotMatch(html, /chProvinces/);
}

function testExportFilters() {
    assert.deepEqual(parseExportFilters(), { channel: 'all', invoice: 'all' });
    assert.deepEqual(parseExportFilters({}), { channel: 'all', invoice: 'all' });
    assert.deepEqual(parseExportFilters({ channel: 'omnicanalidad', invoice: 'not_invoiced' }), {
        channel: 'omnicanalidad',
        invoice: 'not_invoiced',
    });
    assert.deepEqual(parseExportFilters({ channel: 'pedidos_online', invoice: 'invoiced' }), {
        channel: 'pedidos_online',
        invoice: 'invoiced',
    });
    assert.throws(() => parseExportFilters({ channel: 'x' }), (e) => e.statusCode === 400 && /Filtro inválido: channel/.test(e.message));
    assert.throws(() => parseExportFilters({ invoice: 'x' }), (e) => e.statusCode === 400 && /Filtro inválido: invoice/.test(e.message));
}

function fakeOrder(rows, capture) {
    return {
        find(match, proj) {
            capture.match = match;
            capture.proj = proj;
            const chain = {
                sort: (s) => ((capture.sort = s), chain),
                limit: (n) => ((capture.limit = n), chain),
                lean: async () => rows,
            };
            return chain;
        },
    };
}

async function testBilling() {
    const range = parseRange({ from: '2026-11-01', to: '2026-11-30' });
    const rows = [
        {
            orderNumber: '#1001',
            customer: { name: 'Ana', document: '123' },
            total: 1500.5,
            tags: ['a', 'b'],
            note: 'x'.repeat(600),
            shopifyCreatedAt: new Date('2026-11-05T10:00:00Z'),
            channel: 'omnicanalidad',
            invoiceNumber: 'F-1',
        },
        { orderNumber: '#1002', customer: { name: 'Beto' }, total: 10, channel: 'pedidos_online', invoiceNumber: 'Sin facturar' },
    ];
    const cap = {};
    const r = await exportDataset('billing', range, { Order: fakeOrder(rows, cap) }, { channel: 'omnicanalidad', invoice: 'not_invoiced' });
    assert.equal(cap.match.channel, 'omnicanalidad');
    assert.equal(cap.match.invoiceNumber, 'Sin facturar');
    assert.equal(cap.match.cancelledAt, null);
    assert.equal(cap.match.shopifyCreatedAt.$gte, range.from);
    assert.equal(cap.match.shopifyCreatedAt.$lte, range.to);
    assert.deepEqual(cap.sort, { shopifyCreatedAt: -1 });
    assert.equal(cap.limit, 10000);
    const lines = r.csv.replace('﻿', '').split('\r\n');
    assert.equal(lines[0], 'Pedido;Cliente;Documento;Total;Tags;Nota;Fecha pedido;Canal;Factura');
    assert.equal(r.count, 2);
    assert.equal(r.truncated, false);
    const cells = lines[1].split(';');
    assert.equal(cells[0], '#1001');
    assert.equal(cells[3], '1500,5');
    assert.equal(cells[4], 'a, b');
    assert.equal(cells[5], 'x'.repeat(200)); // truncado (plan decía 500, código actual 200)
    assert.equal(cells[7], 'Omnicanalidad');
    assert.equal(cells[8], 'F-1');
    assert.match(lines[2], /;Pedidos online;Sin facturar$/);

    const capInv = {};
    await exportDataset('billing', range, { Order: fakeOrder([], capInv) }, { channel: 'all', invoice: 'invoiced' });
    assert.deepEqual(capInv.match.invoiceNumber, { $ne: 'Sin facturar' });
    assert.equal('channel' in capInv.match, false);

    const capAll = {};
    await exportDataset('billing', range, { Order: fakeOrder([], capAll) });
    assert.deepEqual(Object.keys(capAll.match).sort(), ['cancelledAt', 'shopifyCreatedAt']);
}

async function testNovelty() {
    const range = parseRange({});
    const base = {
        orderNumber: '#2001',
        customer: 'Carla',
        document: '999',
        address1: 'Calle 1',
        address2: 'Apto 2',
        city: 'Cali',
        trackingNumber: 'G1',
        carrier: 'Coordinadora',
        fulfillmentCreatedAt: new Date('2026-11-01T00:00:00Z'),
        lastCarrierUpdateAt: null,
        updatedAt: new Date('2026-11-09T00:00:00Z'),
    };
    const rows = [
        { ...base, line: { sku: 'SKU1', vendor: 'V1' } },
        { ...base, line: { sku: 'SKU2', vendor: 'V2' } },
        { ...base, orderNumber: '#2002', address2: '', line: undefined },
    ];
    let pipeline;
    const Fulfillment = {
        aggregate: async (p) => {
            pipeline = p;
            return rows;
        },
    };
    const r = await exportDataset('novelty', range, { Fulfillment });
    const lines = r.csv.replace('﻿', '').split('\r\n');
    assert.equal(
        lines[0],
        'Pedido;Cliente;Documento;SKU;Vendor;Dirección envío;Ciudad destino;Guía;Transportadora;Fecha creación;Fecha actualización'
    );
    assert.equal(lines[0].split(';').length, 11);
    assert.equal(r.count, 3);
    const c1 = lines[1].split(';');
    assert.equal(c1[3], 'SKU1');
    assert.equal(c1[4], 'V1');
    assert.equal(c1[5], 'Calle 1 Apto 2');
    assert.equal(c1[10], '2026-11-09T00:00:00.000Z'); // fallback updatedAt
    assert.equal(lines[2].split(';')[3], 'SKU2');
    const c3 = lines[3].split(';');
    assert.equal(c3[0], '#2002');
    assert.equal(c3[3], '');
    assert.equal(c3[4], '');
    assert.equal(c3[5], 'Calle 1');

    assert.deepEqual(pipeline[0], { $match: { status: 'Novedad' } });
    const ui = pipeline.findIndex((s) => s.$unwind?.path === '$line');
    assert.ok(ui > 0);
    assert.equal(pipeline[ui].$unwind.preserveNullAndEmptyArrays, true);
    assert.ok(pipeline[ui + 1]?.$limit, '$limit after $unwind');
}

function testCsvInjection() {
    const col = [{ label: 'v', value: (r) => r }];
    const body = (v) => toCsv(col, [v]).split('\r\n')[1];
    assert.equal(body('=1+1'), "'=1+1");
    assert.equal(body('@x'), "'@x");
    assert.equal(body('-5'), '-5');
    assert.equal(body(-5), '-5');
}

async function testDatasetError() {
    await assert.rejects(
        () => exportDataset('otro', parseRange({})),
        (e) => e.statusCode === 400 && /billing/.test(e.message)
    );
}

export async function test() {
    testParseRange();
    testSessionToken();
    testMiddleware();
    testCsv();
    await testHistoryValidation();
    testPage();
    testExportFilters();
    await testBilling();
    await testNovelty();
    testCsvInjection();
    await testDatasetError();
    console.log('✔ dashboard tests OK');
}

if (process.argv[1]?.endsWith('test_dashboard.js')) {
    test().catch((e) => {
        console.error(e);
        process.exit(1);
    });
}
