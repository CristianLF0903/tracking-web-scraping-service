import crypto from 'crypto';
import jwt from 'jsonwebtoken';

export function safeCompare(a, b) {
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Middleware para verificar la validez de un JWT en el encabezado Authorization.
 */
export function verifyToken(req, res, next) {
    if (process.env.REQUIRE_AUTH === 'false') {
        return next();
    }

    const authHeader = req.headers['authorization'] || req.headers['Authorization'];

    if (!authHeader) {
        return res.status(401).json({
            success: false,
            message: 'Acceso denegado. Encabezado Authorization (Bearer token) no proporcionado.',
        });
    }

    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') {
        return res.status(401).json({
            success: false,
            message: 'Formato de token inválido. Formato esperado: "Bearer <token>".',
        });
    }

    const token = parts[1];

    const JWT_SECRET = process.env.JWT_SECRET;
    if (!JWT_SECRET) {
        return res.status(500).json({
            success: false,
            message: 'JWT_SECRET no configurado en el servidor.',
        });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
        return next();
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({
                success: false,
                message: 'El token de autenticación ha caducado.',
            });
        }
        return res.status(401).json({
            success: false,
            message: 'Token de autenticación inválido.',
        });
    }
}

/**
 * Middleware que acepta `x-api-key` (para Shopify Flow / integraciones directas) o JWT Bearer.
 */
export function verifyTokenOrApiKey(req, res, next) {
    if (process.env.REQUIRE_AUTH === 'false') {
        return next();
    }

    const apiKeyHeader = req.headers['x-api-key'];
    if (apiKeyHeader !== undefined) {
        const expectedKey = process.env.API_KEY_SHOPIFY_FLOW;
        if (!expectedKey) {
            return res.status(500).json({
                success: false,
                message: 'API_KEY_SHOPIFY_FLOW no está configurada en el servidor.',
            });
        }
        if (!safeCompare(apiKeyHeader, expectedKey)) {
            return res.status(401).json({
                success: false,
                message: 'API key inválida.',
            });
        }
        req.user = { sub: 'shopify_flow', role: 'api_key' };
        return next();
    }

    return verifyToken(req, res, next);
}

/**
 * Middleware para proteger endpoints de cronjobs mediante Bearer CRON_SECRET.
 */
export function verifyCronSecret(req, res, next) {
    const expectedSecret = process.env.CRON_SECRET;

    if (!expectedSecret) {
        if (process.env.REQUIRE_AUTH === 'false' && process.env.NODE_ENV !== 'production') {
            return next();
        }
        return res.status(500).json({
            success: false,
            message: 'CRON_SECRET no está configurado en el servidor.',
        });
    }

    const authHeader = req.headers['authorization'] || req.headers['Authorization'] || '';
    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer' || !safeCompare(parts[1], expectedSecret)) {
        return res.status(401).json({
            success: false,
            message: 'No autorizado para ejecutar cronjob.',
        });
    }

    return next();
}
