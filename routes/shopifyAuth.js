import express from 'express';
import ShopifySession from '../models/ShopifySession.js';
import {
    getShopifyScopes,
    isValidShopDomain,
    verifyHmac,
    createState,
    verifyState,
    buildAuthorizeUrl,
    exchangeCodeForToken,
    clearTokenCache,
} from '../lib/shopifyAuth.js';

const router = express.Router();

function getBaseUrl(req) {
    if (process.env.SHOPIFY_APP_URL) return process.env.SHOPIFY_APP_URL.replace(/\/+$/, '');
    const host = req.get('x-forwarded-host') || req.get('host');
    const proto = req.get('x-forwarded-proto') || req.protocol;
    return `${proto}://${host}`;
}

// Solo se permite instalar en la tienda configurada
function resolveShop(rawShop) {
    const shop = String(rawShop || process.env.SHOPIFY_STORE || '').toLowerCase();
    if (!isValidShopDomain(shop) || shop !== process.env.SHOPIFY_STORE) return null;
    return shop;
}

// write_X implica read_X
function missingScopes(granted, required) {
    const grantedSet = new Set(String(granted || '').split(',').map((s) => s.trim()).filter(Boolean));
    return String(required)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .filter((scope) => {
            if (grantedSet.has(scope)) return false;
            if (scope.startsWith('read_') && grantedSet.has(`write_${scope.slice(5)}`)) return false;
            return true;
        });
}

// Sesión utilizable: refresh token vigente y scopes completos
async function hasUsableSession(shop) {
    const session = await ShopifySession.findById(shop).lean();
    if (!session?.refreshToken) return false;
    if (session.refreshTokenExpiresAt && new Date(session.refreshTokenExpiresAt) <= new Date()) return false;
    return missingScopes(session.scope, getShopifyScopes()).length === 0;
}

router.get('/install', async (req, res) => {
    const clientId = process.env.SHOPIFY_CLIENT_ID;
    const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
        return res.status(500).json({ success: false, message: 'Faltan SHOPIFY_CLIENT_ID o SHOPIFY_CLIENT_SECRET.' });
    }

    const shop = resolveShop(req.query.shop);
    if (!shop) {
        return res.status(400).json({ success: false, message: 'Tienda inválida.' });
    }

    // Apertura desde el admin con la app ya instalada: ir al panel en vez de repetir OAuth
    if (req.query.force !== '1' && req.query.hmac && verifyHmac(req.query, clientSecret)) {
        try {
            if (await hasUsableSession(shop)) {
                const qs = new URLSearchParams(req.query).toString();
                return res.redirect(302, `/app?${qs}`);
            }
        } catch (err) {
            console.warn('[shopify-install] no se pudo leer la sesión:', err?.message || err);
        }
    }

    const url = buildAuthorizeUrl({
        shop,
        clientId,
        scopes: getShopifyScopes(),
        redirectUri: `${getBaseUrl(req)}/api/shopify/callback`,
        state: createState(clientSecret),
    });
    return res.redirect(302, url);
});

router.get('/callback', async (req, res) => {
    const clientId = process.env.SHOPIFY_CLIENT_ID;
    const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
        return res.status(500).json({ success: false, message: 'Faltan SHOPIFY_CLIENT_ID o SHOPIFY_CLIENT_SECRET.' });
    }

    const { code, state } = req.query;
    const shop = resolveShop(req.query.shop);
    if (!shop || !req.query.shop) {
        return res.status(400).json({ success: false, message: 'Tienda inválida.' });
    }
    if (!code || typeof code !== 'string') {
        return res.status(400).json({ success: false, message: 'Falta el parámetro code.' });
    }
    if (!verifyHmac(req.query, clientSecret)) {
        return res.status(400).json({ success: false, message: 'HMAC inválido.' });
    }
    if (!verifyState(state, clientSecret)) {
        return res.status(400).json({ success: false, message: 'State inválido o expirado. Reiniciar en /api/shopify/install' });
    }

    let tokens;
    try {
        tokens = await exchangeCodeForToken({ shop, clientId, clientSecret, code });
    } catch (error) {
        console.error('Error intercambiando code de Shopify:', error.response?.status || error.message);
        return res.status(502).json({ success: false, message: 'Shopify rechazó el intercambio del code.' });
    }

    const missing = missingScopes(tokens.scope, getShopifyScopes());
    if (missing.length > 0) {
        return res.status(400).json({
            success: false,
            message: `Scopes faltantes en la autorización: ${missing.join(', ')}`,
        });
    }

    await ShopifySession.findOneAndUpdate(
        { _id: shop },
        { $set: { ...tokens, refreshLockUntil: null, installedAt: new Date() } },
        { upsert: true }
    );
    clearTokenCache();

    // App embebida: volver al panel dentro del admin de Shopify
    return res.redirect(302, `https://${shop}/admin/apps/${clientId}`);
});

export default router;
