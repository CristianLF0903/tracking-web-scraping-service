import { Router } from 'express';
import { ensureDBConnection } from '../lib/mongodb.js';
import { verifySignature, handleWebhook } from '../services/whatsappAutoReply.js';

const router = Router();

// Resumen sin datos personales del payload (diagnóstico de entregas de Meta)
function summarizePayload(body) {
    const changes = (body?.entry || []).flatMap((e) => e?.changes || []);
    return {
        object: body?.object,
        changes: changes.map((c) => ({
            field: c?.field,
            phoneNumberId: c?.value?.metadata?.phone_number_id,
            expectedPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || null,
            messages: (c?.value?.messages || []).map((m) => m?.type),
            statuses: (c?.value?.statuses || []).map((s) => s?.status),
            errors: (c?.value?.errors || c?.value?.statuses?.flatMap((s) => s?.errors || []) || []).map((e) => e?.code),
        })),
    };
}

// ─── GET /api/whatsapp/webhook — verificación de Meta ────────────────────────
router.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const expected = process.env.WHATSAPP_VERIFY_TOKEN;
    if (mode === 'subscribe' && expected && token === expected) {
        return res.status(200).type('text/plain').send(String(challenge ?? ''));
    }
    return res.sendStatus(403);
});

// ─── POST /api/whatsapp/webhook — mensajes entrantes ─────────────────────────
router.post('/webhook', async (req, res, next) => {
    const secret = process.env.WHATSAPP_APP_SECRET;
    if (!secret) {
        console.error('[whatsapp-webhook] WHATSAPP_APP_SECRET no configurado');
        return res.sendStatus(500);
    }
    if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'), secret)) {
        return res.sendStatus(401);
    }
    return ensureDBConnection(req, res, next);
}, async (req, res) => {
    try {
        const result = await handleWebhook(req.body);
        console.log('[whatsapp-webhook]', JSON.stringify({ ...result, payload: summarizePayload(req.body) }));
    } catch (err) {
        // Siempre 200 tras firma válida: evita reintentos en cadena de Meta
        console.error('[whatsapp-webhook] error:', err?.message || err);
    }
    return res.sendStatus(200);
});

export default router;
