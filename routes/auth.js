import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { safeCompare } from '../middlewares/auth.js';

const router = Router();

const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '24h';

// ─── POST /api/auth/token ──────────────────────────────────────────────────────
// Genera y retorna un JWT de acceso al presentar credenciales válidas.
router.post('/token', (req, res) => {
    const JWT_SECRET = process.env.JWT_SECRET;
    const API_CLIENT_ID = process.env.API_CLIENT_ID;
    const API_CLIENT_SECRET = process.env.API_CLIENT_SECRET;
    for (const [name, value] of [
        ['JWT_SECRET', JWT_SECRET],
        ['API_CLIENT_ID', API_CLIENT_ID],
        ['API_CLIENT_SECRET', API_CLIENT_SECRET],
    ]) {
        if (!value) {
            return res.status(500).json({
                success: false,
                message: `${name} no configurado en el servidor.`,
            });
        }
    }

    const { clientId, clientSecret } = req.body || {};

    if (!clientId || !clientSecret) {
        return res.status(400).json({
            success: false,
            message: 'Se requieren los campos "clientId" y "clientSecret" en el cuerpo de la petición.',
        });
    }

    const idOk = safeCompare(clientId, API_CLIENT_ID);
    const secretOk = safeCompare(clientSecret, API_CLIENT_SECRET);
    if (!idOk || !secretOk) {
        return res.status(401).json({
            success: false,
            message: 'Credenciales de autenticación inválidas.',
        });
    }

    const payload = {
        sub: clientId,
        role: 'api_client',
        createdAt: new Date().toISOString(),
    };

    const token = jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });

    return res.json({
        success: true,
        token,
        tokenType: 'Bearer',
        expiresIn: JWT_EXPIRES_IN,
    });
});

export default router;
