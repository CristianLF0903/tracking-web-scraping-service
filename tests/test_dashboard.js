import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { parseRange, toCsv, exportDataset, searchShipments, getShipmentHistory } from '../services/dashboard.js';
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
        ]
    );
    assert.equal(csv, '﻿Guía;Detalle\r\nA1;"Dirección; errada"\r\n"B""2";"línea\nnueva"\r\n;\r\n');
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
}

export async function test() {
    testParseRange();
    testSessionToken();
    testMiddleware();
    testCsv();
    await testHistoryValidation();
    testPage();
    console.log('✔ dashboard tests OK');
}

if (process.argv[1]?.endsWith('test_dashboard.js')) {
    test().catch((e) => {
        console.error(e);
        process.exit(1);
    });
}
