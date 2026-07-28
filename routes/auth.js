import { Router } from 'express';
import jwt from 'jsonwebtoken';

const router = Router();

const JWT_SECRET = process.env.JWT_SECRET || 'tracking-api-super-secret-key-2026';
const API_CLIENT_ID = process.env.API_CLIENT_ID || 'tracking_admin';
const API_CLIENT_SECRET = process.env.API_CLIENT_SECRET || 'tracking_secret_2026';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '24h';

// ─── POST /api/auth/token ──────────────────────────────────────────────────────
// Genera y retorna un JWT de acceso al presentar credenciales válidas.
router.post('/token', (req, res) => {
    const { clientId, clientSecret } = req.body || {};

    if (!clientId || !clientSecret) {
        return res.status(400).json({
            success: false,
            message: 'Se requieren los campos "clientId" y "clientSecret" en el cuerpo de la petición.',
        });
    }

    if (clientId !== API_CLIENT_ID || clientSecret !== API_CLIENT_SECRET) {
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
