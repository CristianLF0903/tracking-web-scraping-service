import assert from 'node:assert/strict';
import {
    DEFAULT_TEMPLATES,
    buildValues,
    buildTemplatePayload,
    missingParams,
    isValidPhone,
    classifyError,
    sendTemplate,
    getTemplateConfig,
    clearTemplateCache,
} from '../lib/whatsapp.js';

let failed = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log(`ok - ${name}`);
    } catch (err) {
        failed++;
        console.error(`FAIL - ${name}: ${err.message}`);
    }
}

const order = { orderNumber: '#1234', customer: { firstName: 'Ana', lastName: 'Pérez' } };
const fulfillment = { trackingNumber: "'ABC123" };

await test('buildValues limpia # y comilla', () => {
    const v = buildValues(order, fulfillment);
    assert.equal(v.customer_name, 'Ana Pérez');
    assert.equal(v.order_name, '1234');
    assert.equal(v.tracking_number, 'ABC123');
    assert.ok(v.tracking_url.startsWith('http'));
});

await test('buildValues fallback customer.name', () => {
    const v = buildValues({ orderNumber: '9', customer: { name: 'Luis' } }, null);
    assert.equal(v.customer_name, 'Luis');
    assert.equal(v.tracking_number, '');
});

await test('payload exacto pedido_enviado', () => {
    const values = {
        customer_name: 'Ana Pérez',
        order_name: '1234',
        tracking_number: 'ABC123',
        company: 'Servientrega',
        tracking_url: 'https://x.co/t',
    };
    const payload = buildTemplatePayload({ to: '3001234567', tpl: DEFAULT_TEMPLATES.shipped, values });
    assert.deepEqual(payload, {
        messaging_product: 'whatsapp',
        to: '573001234567',
        type: 'template',
        template: {
            name: 'pedido_enviado',
            language: { code: 'es_CO' },
            components: [
                {
                    type: 'body',
                    parameters: [
                        { type: 'text', text: 'Ana Pérez', parameter_name: 'customer_name' },
                        { type: 'text', text: '1234', parameter_name: 'order_name' },
                        { type: 'text', text: 'ABC123', parameter_name: 'tracking_number' },
                        { type: 'text', text: 'Servientrega', parameter_name: 'company' },
                        { type: 'text', text: 'https://x.co/t', parameter_name: 'tracking_url' },
                    ],
                },
            ],
        },
    });
});

await test('payload pedido_novedad con company', () => {
    const values = buildValues(order, { trackingNumber: 'ABC123', trackingCompany: 'Servientrega' });
    const p = buildTemplatePayload({ to: '3001234567', tpl: DEFAULT_TEMPLATES.novelty, values });
    assert.equal(p.template.name, 'pedido_novedad');
    assert.equal(p.template.language.code, 'es_CO');
    assert.deepEqual(p.template.components[0].parameters, [
        { type: 'text', text: 'Ana Pérez', parameter_name: 'customer_name' },
        { type: 'text', text: '1234', parameter_name: 'order_name' },
        { type: 'text', text: 'ABC123', parameter_name: 'tracking_number' },
        { type: 'text', text: 'Servientrega', parameter_name: 'company' },
    ]);
});

await test('payload sin params omite components', () => {
    const p = buildTemplatePayload({ to: '3001234567', tpl: { name: 'x', language: 'es', params: [], enabled: true }, values: {} });
    assert.equal('components' in p.template, false);
});

await test('payload conserva params vacios', () => {
    const p = buildTemplatePayload({
        to: '3001234567',
        tpl: DEFAULT_TEMPLATES.shipped,
        values: { customer_name: 'A', order_name: '1', tracking_number: '', company: 'C', tracking_url: 'u' },
    });
    assert.equal(p.template.components[0].parameters.length, 5);
});

await test('missingParams', () => {
    const v = buildValues(order, { trackingNumber: '', trackingCompany: 'Servientrega' });
    assert.deepEqual(missingParams(DEFAULT_TEMPLATES.shipped, v), ['tracking_number']);
    assert.deepEqual(
        missingParams(DEFAULT_TEMPLATES.shipped, buildValues(order, { ...fulfillment, trackingCompany: 'Servientrega' })),
        []
    );
    assert.deepEqual(missingParams(DEFAULT_TEMPLATES.shipped, buildValues(order, fulfillment)), ['company']);
    const nv = buildValues(order, { trackingNumber: 'ABC123' });
    assert.deepEqual(missingParams(DEFAULT_TEMPLATES.novelty, nv), ['company']);
    assert.deepEqual(missingParams(DEFAULT_TEMPLATES.novelty, buildValues(order, null)), ['tracking_number', 'company']);
    assert.deepEqual(
        missingParams(DEFAULT_TEMPLATES.novelty, buildValues(order, { ...fulfillment, trackingCompany: 'Servientrega' })),
        []
    );
});

await test('isValidPhone', () => {
    assert.equal(isValidPhone('3001234567'), true);
    assert.equal(isValidPhone('573001234567'), true);
    assert.equal(isValidPhone('+57 300 123 4567'), true);
    assert.equal(isValidPhone('6041234567'), false);
    assert.equal(isValidPhone('12345'), false);
    assert.equal(isValidPhone(''), false);
});

await test('classifyError', () => {
    const e = (status, code) => ({ response: { status, data: { error: { code } } } });
    assert.equal(classifyError(e(429)), 'retry');
    assert.equal(classifyError(e(500)), 'retry');
    for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']) {
        assert.equal(classifyError(Object.assign(new Error(code), { code })), 'retry');
    }
    for (const code of ['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET']) {
        assert.equal(classifyError(Object.assign(new Error(code), { code })), 'ambiguous');
    }
    assert.equal(classifyError(new Error('socket hang up')), 'ambiguous');
    assert.equal(classifyError(new Error('ECONNRESET')), 'ambiguous');
    assert.equal(classifyError(e(400, 132001)), 'permanent');
    assert.equal(classifyError(e(400, 131056)), 'retry');
    assert.equal(classifyError(e(401)), 'auth');
    assert.equal(classifyError(e(400, 190)), 'auth');
});

await test('sendTemplate usa http falso', async () => {
    process.env.WHATSAPP_TOKEN = 'tok';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '999';
    let seen;
    const http = {
        post: async (url, body, cfg) => {
            seen = { url, body, cfg };
            return { data: { messages: [{ id: 'wamid.X' }] } };
        },
    };
    const r = await sendTemplate(
        { to: '3001234567', tpl: DEFAULT_TEMPLATES.delivered, values: { customer_name: 'A', order_name: '1' } },
        { http }
    );
    assert.deepEqual(r, { waMessageId: 'wamid.X' });
    assert.equal(seen.url, 'https://graph.facebook.com/v25.0/999/messages');
    assert.equal(seen.cfg.headers.Authorization, 'Bearer tok');
    assert.equal(seen.cfg.timeout, 10000);
    await sendTemplate(
        { to: '3001234567', tpl: DEFAULT_TEMPLATES.delivered, values: { customer_name: 'A', order_name: '1' } },
        { http, timeoutMs: 2500 }
    );
    assert.equal(seen.cfg.timeout, 2500);
});

await test('sendTemplate sin token lanza', async () => {
    delete process.env.WHATSAPP_TOKEN;
    await assert.rejects(
        sendTemplate({ to: '3001234567', tpl: DEFAULT_TEMPLATES.delivered, values: {} }, { http: {} }),
        /WHATSAPP_TOKEN no configurado/
    );
});

await test('getTemplateConfig sin BD devuelve defaults', async () => {
    clearTemplateCache();
    const cfg = await getTemplateConfig();
    assert.equal(cfg.shipped.name, 'pedido_enviado');
    assert.equal(cfg.paid.name, 'pedido_pagado');
    assert.equal(cfg.paid.enabled, true);
});

if (failed) {
    console.error(`${failed} fallaron`);
    process.exit(1);
}
console.log('todas pasaron');
process.exit(0);
