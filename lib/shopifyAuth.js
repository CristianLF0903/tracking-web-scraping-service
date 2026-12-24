import crypto from 'node:crypto';
import axios from 'axios';
import { connectDB } from './mongodb.js';
import ShopifySession from '../models/ShopifySession.js';

export const SHOPIFY_SCOPES =
    'read_orders,read_products,read_fulfillments,write_fulfillments,read_merchant_managed_fulfillment_orders,write_merchant_managed_fulfillment_orders,read_shipping';

// Se lee en runtime porque dotenv se carga después de los imports
export function getShopifyScopes() {
    return process.env.SHOPIFY_SCOPES || SHOPIFY_SCOPES;
}

const STATE_MAX_AGE_MS = 10 * 60 * 1000;
const TOKEN_MIN_VALIDITY_MS = 5 * 60 * 1000; // renovar si quedan menos de 5 min
const LOCK_MS = 20 * 1000;
const WAIT_MAX_MS = 10 * 1000;
const WAIT_STEP_MS = 500;

// Caché en memoria por tienda: { accessToken, expiresAt(ms) }
const tokenCache = new Map();

export function clearTokenCache() {
    tokenCache.clear();
}

export function isValidShopDomain(shop) {
    return typeof shop === 'string' && /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop);
}

function safeEqualHex(a, b) {
    const bufA = Buffer.from(String(a), 'utf8');
    const bufB = Buffer.from(String(b), 'utf8');
    return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifica el hmac que Shopify agrega al callback de OAuth.
 */
export function verifyHmac(query, secret) {
    if (!query || !secret || !query.hmac) return false;
    const message = Object.keys(query)
        .filter((key) => key !== 'hmac')
        .sort()
        .map((key) => `${key}=${Array.isArray(query[key]) ? query[key].join(',') : query[key]}`)
        .join('&');
    const digest = crypto.createHmac('sha256', secret).update(message).digest('hex');
    return safeEqualHex(digest, String(query.hmac));
}

function signState(payload, secret) {
    return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * State firmado y sin almacenamiento (serverless): `${ts}.${nonce}.${hmac}`.
 */
export function createState(secret, now = Date.now()) {
    const payload = `${now}.${crypto.randomBytes(16).toString('hex')}`;
    return `${payload}.${signState(payload, secret)}`;
}

export function verifyState(state, secret, now = Date.now(), maxAgeMs = STATE_MAX_AGE_MS) {
    if (typeof state !== 'string' || !secret) return false;
    const parts = state.split('.');
    if (parts.length !== 3) return false;
    const [ts, nonce, signature] = parts;
    if (!safeEqualHex(signState(`${ts}.${nonce}`, secret), signature)) return false;
    const age = now - Number(ts);
    return Number.isFinite(age) && age >= 0 && age <= maxAgeMs;
}

export function buildAuthorizeUrl({ shop, clientId, scopes, redirectUri, state }) {
    const params = new URLSearchParams({
        client_id: clientId,
        scope: scopes,
        redirect_uri: redirectUri,
        state,
    });
    return `https://${shop}/admin/oauth/authorize?${params.toString()}`;
}

function normalizeTokenResponse(data, now = Date.now()) {
    return {
        accessToken: data.access_token,
        accessTokenExpiresAt: new Date(now + Number(data.expires_in || 0) * 1000),
        refreshToken: data.refresh_token || '',
        refreshTokenExpiresAt: data.refresh_token_expires_in
            ? new Date(now + Number(data.refresh_token_expires_in) * 1000)
            : null,
        scope: data.scope || '',
    };
}

function classifyTokenError(error) {
    const status = error?.response?.status;
    const code = error?.response?.data?.error;
    if (status === 401 || (status === 400 && code === 'invalid_grant')) {
        const err = new Error('Token de Shopify inválido o expirado: reinstalar la app en /api/shopify/install');
        err.code = 'SHOPIFY_REAUTHORIZE';
        return err;
    }
    return error;
}

async function postToken(shop, params, http) {
    try {
        const response = await http.post(
            `https://${shop}/admin/oauth/access_token`,
            new URLSearchParams(params).toString(),
            {
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
                timeout: 15000,
            }
        );
        return normalizeTokenResponse(response.data);
    } catch (error) {
        throw classifyTokenError(error);
    }
}

export function exchangeCodeForToken({ shop, clientId, clientSecret, code, http = axios }) {
    return postToken(
        shop,
        { client_id: clientId, client_secret: clientSecret, code, expiring: '1' },
        http
    );
}

export function refreshAccessToken({ shop, clientId, clientSecret, refreshToken, http = axios }) {
    return postToken(
        shop,
        {
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
        },
        http
    );
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTokenValid(session, now) {
    return (
        !!session?.accessToken &&
        session.accessTokenExpiresAt &&
        new Date(session.accessTokenExpiresAt).getTime() - now > TOKEN_MIN_VALIDITY_MS
    );
}

function cacheSession(shop, session) {
    tokenCache.set(shop, {
        accessToken: session.accessToken,
        expiresAt: new Date(session.accessTokenExpiresAt).getTime(),
    });
}

async function refreshWithLock(shop, session, forceRefresh) {
    const now = new Date();
    const locked = await ShopifySession.findOneAndUpdate(
        { _id: shop, $or: [{ refreshLockUntil: null }, { refreshLockUntil: { $lt: now } }] },
        { $set: { refreshLockUntil: new Date(now.getTime() + LOCK_MS) } },
        { returnDocument: 'after' }
    ).lean();

    if (locked) {
        try {
            // Otro proceso pudo refrescar justo antes de tomar el lock
            if (!forceRefresh && isTokenValid(locked, Date.now())) {
                await ShopifySession.updateOne({ _id: shop }, { $set: { refreshLockUntil: null } });
                cacheSession(shop, locked);
                return locked.accessToken;
            }
            if (
                !locked.refreshToken ||
                (locked.refreshTokenExpiresAt && new Date(locked.refreshTokenExpiresAt).getTime() <= Date.now())
            ) {
                const err = new Error('Refresh token de Shopify vencido: reinstalar la app en /api/shopify/install');
                err.code = 'SHOPIFY_REAUTHORIZE';
                throw err;
            }
            const tokens = await refreshAccessToken({
                shop,
                clientId: process.env.SHOPIFY_CLIENT_ID,
                clientSecret: process.env.SHOPIFY_CLIENT_SECRET,
                refreshToken: locked.refreshToken,
            });
            // Rotación: se guardan access y refresh token nuevos
            await ShopifySession.updateOne(
                { _id: shop },
                { $set: { ...tokens, scope: tokens.scope || locked.scope, refreshLockUntil: null } }
            );
            cacheSession(shop, tokens);
            return tokens.accessToken;
        } catch (error) {
            await ShopifySession.updateOne({ _id: shop }, { $set: { refreshLockUntil: null } }).catch(() => {});
            throw error;
        }
    }

    // Otro proceso está refrescando: esperar a que termine
    const initialExpiry = session.accessTokenExpiresAt ? new Date(session.accessTokenExpiresAt).getTime() : 0;
    const deadline = Date.now() + WAIT_MAX_MS;
    while (Date.now() < deadline) {
        await sleep(WAIT_STEP_MS);
        const current = await ShopifySession.findById(shop).lean();
        if (!current) break;
        const expiry = current.accessTokenExpiresAt ? new Date(current.accessTokenExpiresAt).getTime() : 0;
        if (expiry !== initialExpiry && isTokenValid(current, Date.now())) {
            cacheSession(shop, current);
            return current.accessToken;
        }
        if (!current.refreshLockUntil && !isTokenValid(current, Date.now())) break;
    }
    throw new Error('No se pudo obtener un token de Shopify vigente (refresh en curso o fallido).');
}

/**
 * Devuelve un access token vigente de Shopify. Si existe SHOPIFY_ADMIN_ACCESS_TOKEN (legacy) lo usa
 * y no toca la BD; si no, lee la sesión OAuth de MongoDB y la refresca cuando hace falta.
 */
export async function getAccessToken({ forceRefresh = false } = {}) {
    const legacy = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
    if (legacy) return legacy;

    const shop = process.env.SHOPIFY_STORE;
    if (!shop) {
        throw new Error('Falta la variable de entorno SHOPIFY_STORE.');
    }

    if (!forceRefresh) {
        const cached = tokenCache.get(shop);
        if (cached && cached.expiresAt - Date.now() > TOKEN_MIN_VALIDITY_MS) {
            return cached.accessToken;
        }
    }

    await connectDB();
    const session = await ShopifySession.findById(shop).lean();
    if (!session) {
        throw new Error('App de Shopify no instalada: abrir /api/shopify/install');
    }

    if (!forceRefresh && isTokenValid(session, Date.now())) {
        cacheSession(shop, session);
        return session.accessToken;
    }

    return refreshWithLock(shop, session, forceRefresh);
}
