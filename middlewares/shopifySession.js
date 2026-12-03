import jwt from 'jsonwebtoken';

/**
 * Verifica el session token de App Bridge (JWT HS256 firmado con el client secret).
 * Retorna el payload o lanza si es inválido.
 */
export function verifySessionToken(token, { clientId, clientSecret, shop }) {
    const payload = jwt.verify(token, clientSecret, {
        algorithms: ['HS256'],
        audience: clientId,
        clockTolerance: 10,
    });
    const dest = String(payload.dest || '').replace(/^https:\/\//, '');
    if (shop && dest !== shop) throw new Error('dest no coincide con SHOPIFY_STORE');
    return payload;
}

/**
 * Middleware: exige `Authorization: Bearer <session token>` del panel embebido.
 */
export function requireShopifySession(req, res, next) {
    const clientId = process.env.SHOPIFY_CLIENT_ID;
    const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
        return res.status(500).json({ success: false, message: 'Faltan SHOPIFY_CLIENT_ID o SHOPIFY_CLIENT_SECRET.' });
    }
    const [scheme, token] = String(req.get('authorization') || '').split(' ');
    if (scheme !== 'Bearer' || !token) {
        return res.status(401).json({ success: false, message: 'Session token requerido.' });
    }
    try {
        req.shopifySession = verifySessionToken(token, {
            clientId,
            clientSecret,
            shop: process.env.SHOPIFY_STORE,
        });
        return next();
    } catch (err) {
        return res.status(401).json({ success: false, message: `Session token inválido: ${err.message}` });
    }
}
