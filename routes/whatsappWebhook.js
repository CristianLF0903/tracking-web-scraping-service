import { Router } from 'express';
import { ensureDBConnection } from '../lib/mongodb.js';
import { verifySignature, handleWebhook } from '../services/whatsappAutoReply.js';

const router = Router();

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
        if (result.received) console.log('[whatsapp-webhook]', JSON.stringify(result));
    } catch (err) {
        // Siempre 200 tras firma válida: evita reintentos en cadena de Meta
        console.error('[whatsapp-webhook] error:', err?.message || err);
    }
    return res.sendStatus(200);
});

export default router;
