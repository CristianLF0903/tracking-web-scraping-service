import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifySignature, extractMessages, handleWebhook } from '../services/whatsappAutoReply.js';
import { enqueueNotification, dispatchPending, dispatchByKey } from '../services/notifications.js';

const PHONE_ID = '111';

function payload(messages, { phoneId = PHONE_ID, statuses } = {}) {
    return {
        object: 'whatsapp_business_account',
        entry: [
            {
                changes: [
                    {
                        field: 'messages',
                        value: { metadata: { phone_number_id: phoneId }, messages, statuses },
                    },
                ],
            },
        ],
    };
}

function withEnv(vars, fn) {
    const prev = {};
    for (const [k, v] of Object.entries(vars)) {
        prev[k] = process.env[k];
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    return Promise.resolve()
        .then(fn)
        .finally(() => {
            for (const [k, v] of Object.entries(prev)) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
        });
}

function fakeStore({ recentSent = false } = {}) {
    const docs = new Map();
    return {
        docs,
        create: async (d) => {
            if (docs.has(d._id)) {
                const e = new Error('E11000 duplicate key');
                e.code = 11000;
                throw e;
            }
            docs.set(d._id, { ...d });
        },
        updateOne: async (f, u) => Object.assign(docs.get(f._id), u.$set),
        findOne: () => ({ lean: async () => (recentSent ? { _id: 'x' } : null) }),
    };
}

function testSignature() {
    const body = Buffer.from('{"a":1}');
    const sig = `sha256=${crypto.createHmac('sha256', 's3cr3t').update(body).digest('hex')}`;
    assert.equal(verifySignature(body, sig, 's3cr3t'), true);
    assert.equal(verifySignature(body, sig, 'otro'), false);
    assert.equal(verifySignature(body, 'sha256=abc', 's3cr3t'), false);
    assert.equal(verifySignature(undefined, sig, 's3cr3t'), false);
    assert.equal(verifySignature(body, sig, undefined), false);
}

function testExtract() {
    const msgs = extractMessages(payload([{ id: 'w1', from: '573001112233', type: 'text' }]), PHONE_ID);
    assert.deepEqual(msgs, [{ id: 'w1', from: '573001112233', type: 'text' }]);
    // Otro número de negocio
    assert.equal(extractMessages(payload([{ id: 'w1', from: '57300' }], { phoneId: '999' }), PHONE_ID).length, 0);
    // Solo statuses
    assert.equal(extractMessages(payload(undefined, { statuses: [{ id: 's' }] }), PHONE_ID).length, 0);
    assert.equal(extractMessages({ object: 'page' }, PHONE_ID).length, 0);
}

async function testHandle() {
    const env = {
        WHATSAPP_TOKEN: 't',
        WHATSAPP_PHONE_NUMBER_ID: PHONE_ID,
        WHATSAPP_AUTOREPLY_ENABLED: undefined,
        WHATSAPP_AUTOREPLY_COOLDOWN_MIN: undefined,
    };
    await withEnv(env, async () => {
        const store = fakeStore();
        const sent = [];
        const send = async (args) => {
            sent.push(args);
            return { waMessageId: 'out1' };
        };
        const body = payload([
            { id: 'w1', from: '573001112233', type: 'text' },
            { id: 'w2', from: '573001112233', type: 'reaction' },
        ]);
        const r = await handleWebhook(body, {}, { InboundMessage: store, send });
        assert.deepEqual(r, { received: 2, sent: 1, skipped: 1, failed: 0, duplicate: 0 });
        assert.deepEqual(sent, [{ waId: '573001112233', name: 'linea_informativa', language: 'es_CO' }]);
        assert.equal(store.docs.get('w1').replyStatus, 'sent');
        assert.equal(store.docs.get('w2').skipReason, 'type_reaction');

        // Reintento de Meta con el mismo wamid
        const r2 = await handleWebhook(payload([{ id: 'w1', from: '573001112233', type: 'text' }]), {}, { InboundMessage: store, send });
        assert.equal(r2.duplicate, 1);
        assert.equal(sent.length, 1);

        // Fallo de envío
        const failStore = fakeStore();
        const boom = async () => {
            const e = new Error('bad');
            e.response = { status: 400, data: { error: { code: 132001, message: 'template not found' } } };
            throw e;
        };
        const r3 = await handleWebhook(payload([{ id: 'w9', from: '57300', type: 'text' }]), {}, { InboundMessage: failStore, send: boom });
        assert.equal(r3.failed, 1);
        assert.match(failStore.docs.get('w9').lastError, /permanent: template not found/);
    });

    await withEnv({ ...env, WHATSAPP_AUTOREPLY_COOLDOWN_MIN: '60' }, async () => {
        const store = fakeStore({ recentSent: true });
        const r = await handleWebhook(payload([{ id: 'w3', from: '57300', type: 'text' }]), {}, {
            InboundMessage: store,
            send: async () => assert.fail('no debe enviar en cooldown'),
        });
        assert.equal(r.skipped, 1);
        assert.equal(store.docs.get('w3').skipReason, 'cooldown');
    });

    await withEnv({ ...env, WHATSAPP_AUTOREPLY_ENABLED: 'false' }, async () => {
        const r = await handleWebhook(payload([{ id: 'w4', from: '57300', type: 'text' }]), {}, {
            InboundMessage: fakeStore(),
            send: async () => assert.fail('no debe enviar con flag off'),
        });
        assert.equal(r.disabled, 'flag_off');
    });
}

async function testNotificationsFlag() {
    await withEnv({ WHATSAPP_NOTIFICATIONS_ENABLED: 'false', WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: PHONE_ID }, async () => {
        const Notification = { create: async () => assert.fail('no debe encolar') };
        assert.deepEqual(await enqueueNotification({ trigger: 'paid', orderId: '1' }, { Notification }), { disabled: true });
        assert.deepEqual(await dispatchPending(), { disabled: 'flag_off' });
        assert.deepEqual(await dispatchByKey('paid:1'), { disabled: 'flag_off' });
    });
}

export async function test() {
    testSignature();
    testExtract();
    await testHandle();
    await testNotificationsFlag();
    console.log('✔ whatsapp webhook tests OK');
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('test_whatsapp_webhook.js')) {
    test().catch((e) => {
        console.error(e);
        process.exit(1);
    });
}
