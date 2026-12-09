import assert from 'node:assert/strict';
import { triggersForTransition, dedupeKeyFor, dispatchPending, dispatchByKey } from '../services/notifications.js';

function testTriggers() {
    const t = triggersForTransition;
    assert.deepEqual(t('Novedad', 'Novedad'), []);
    assert.deepEqual(t('Novedad', 'Entregado'), ['delivered']);
    assert.deepEqual(t('Novedad', 'En camino'), ['novelty_resolved']);
    assert.deepEqual(t('Enviado', 'En camino'), ['in_transit']);
    assert.deepEqual(t('Preparando', 'Enviado'), ['shipped']);
    assert.deepEqual(t('Enviado', 'Novedad'), ['novelty']);
    assert.deepEqual(t('En camino', 'Novedad'), ['novelty']);
    assert.deepEqual(t('En camino', 'Entregado'), ['delivered']);
    assert.deepEqual(t('Preparando', 'Preparando'), []);
    assert.deepEqual(t('Enviado', 'Preparando'), []);
}

function testDedupe() {
    assert.equal(dedupeKeyFor({ trigger: 'paid', orderId: '1' }), 'paid:1');
    assert.equal(dedupeKeyFor({ trigger: 'invoice', orderId: '1', fulfillmentId: 'f' }), 'invoice:1');
    assert.equal(dedupeKeyFor({ trigger: 'shipped', orderId: '1', fulfillmentId: 'f' }), 'shipped:f');
    assert.equal(dedupeKeyFor({ trigger: 'in_transit', orderId: '1', fulfillmentId: 'f' }), 'in_transit:f');
    assert.equal(dedupeKeyFor({ trigger: 'delivered', orderId: '1', fulfillmentId: 'f' }), 'delivered:f');
    assert.equal(dedupeKeyFor({ trigger: 'novelty', orderId: '1', fulfillmentId: 'f', noveltySeq: 2 }), 'novelty:f:2');
    assert.equal(dedupeKeyFor({ trigger: 'novelty_resolved', orderId: '1', fulfillmentId: 'f', noveltySeq: 0 }), 'novelty_resolved:f:0');
}

async function testDisabled() {
    const prevT = process.env.WHATSAPP_TOKEN;
    const prevP = process.env.WHATSAPP_PHONE_NUMBER_ID;
    delete process.env.WHATSAPP_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    try {
        // Sin token no se toca la DB
        assert.deepEqual(await dispatchPending(), { disabled: 'no_token' });
    } finally {
        if (prevT !== undefined) process.env.WHATSAPP_TOKEN = prevT;
        if (prevP !== undefined) process.env.WHATSAPP_PHONE_NUMBER_ID = prevP;
    }
}

function fakeDeps({ sendImpl, fulfillment = { trackingNumber: 'ABC', trackingCompany: 'Servientrega' }, attempts = 1 }) {
    const updates = [];
    const doc = { _id: 'n1', trigger: 'shipped', orderId: 'o1', fulfillmentId: 'f1', dedupeKey: 'shipped:f1', attempts };
    const lean = (v) => ({ lean: async () => v });
    return {
        updates,
        deps: {
            Notification: {
                findOneAndUpdate: async () => doc,
                updateOne: async (_f, u) => updates.push(u.$set),
            },
            Order: { findById: () => lean({ orderNumber: '1', customer: { firstName: 'A', phone: '3001234567' } }) },
            Fulfillment: { findById: () => lean(fulfillment) },
            sendTemplate: sendImpl,
        },
    };
}

async function testDispatchPolicies() {
    const prev = { t: process.env.WHATSAPP_TOKEN, p: process.env.WHATSAPP_PHONE_NUMBER_ID };
    process.env.WHATSAPP_TOKEN = 'tok';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '1';
    try {
        // Sin trackingNumber: skip, nunca envía
        let called = false;
        let f = fakeDeps({ sendImpl: async () => { called = true; return {}; }, fulfillment: { trackingNumber: '', trackingCompany: 'Servientrega' } });
        let r = await dispatchByKey('shipped:f1', {}, f.deps);
        assert.equal(r.outcome, 'skipped');
        assert.equal(called, false);
        assert.equal(f.updates[0].status, 'skipped');
        assert.equal(f.updates[0].skipReason, 'missing_param:tracking_number');

        // Timeout sin respuesta: failed ambiguous, sin reintento
        f = fakeDeps({ sendImpl: async () => { throw Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }); } });
        r = await dispatchByKey('shipped:f1', {}, f.deps);
        assert.equal(r.outcome, 'failed');
        assert.equal(f.updates[0].status, 'failed');
        assert.match(f.updates[0].lastError, /^ambiguous_no_response: /);

        // Conexión rechazada: reintento
        f = fakeDeps({ sendImpl: async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); } });
        r = await dispatchByKey('shipped:f1', {}, f.deps);
        assert.equal(r.outcome, 'retried');

        // timeoutMs se propaga (menos 500)
        let seenTimeout;
        f = fakeDeps({ sendImpl: async (_a, o) => { seenTimeout = o.timeoutMs; return { waMessageId: 'w' }; } });
        await dispatchByKey('shipped:f1', { timeoutMs: 5000 }, f.deps);
        assert.equal(seenTimeout, 4500);
    } finally {
        for (const [k, v] of [['WHATSAPP_TOKEN', prev.t], ['WHATSAPP_PHONE_NUMBER_ID', prev.p]]) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
}

testTriggers();
testDedupe();
await testDispatchPolicies();
await testDisabled();
console.log('test_notifications OK');
