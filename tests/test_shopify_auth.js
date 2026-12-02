import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
    SHOPIFY_SCOPES,
    isValidShopDomain,
    verifyHmac,
    createState,
    verifyState,
    buildAuthorizeUrl,
    exchangeCodeForToken,
    refreshAccessToken,
    getAccessToken,
    clearTokenCache,
} from '../lib/shopifyAuth.js';

let failed = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log(`ok - ${name}`);
    } catch (err) {
        failed++;
        console.error(`FAIL - ${name}: ${err.message}`);
    }
}

const secret = 'secreto_de_prueba';

function signQuery(query) {
    const message = Object.keys(query)
        .sort()
        .map((k) => `${k}=${query[k]}`)
        .join('&');
    return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

await test('verifyHmac válido', () => {
    const query = { code: 'abc', shop: 'x.myshopify.com', state: 's', timestamp: '1700000000' };
    assert.equal(verifyHmac({ ...query, hmac: signQuery(query) }, secret), true);
});

await test('verifyHmac rechaza query alterada', () => {
    const query = { code: 'abc', shop: 'x.myshopify.com', timestamp: '1700000000' };
    const hmac = signQuery(query);
    assert.equal(verifyHmac({ ...query, code: 'otro', hmac }, secret), false);
    assert.equal(verifyHmac({ ...query }, secret), false);
});

await test('state válido', () => {
    const now = 1_700_000_000_000;
    assert.equal(verifyState(createState(secret, now), secret, now + 1000), true);
});

await test('state expirado', () => {
    const now = 1_700_000_000_000;
    assert.equal(verifyState(createState(secret, now), secret, now + 11 * 60 * 1000), false);
});

await test('state alterado o con otro secreto', () => {
    const now = 1_700_000_000_000;
    const state = createState(secret, now);
    const [ts, nonce, sig] = state.split('.');
    assert.equal(verifyState(`${ts}.${nonce}.${'0'.repeat(sig.length)}`, secret, now), false);
    assert.equal(verifyState(`${now + 1}.${nonce}.${sig}`, secret, now), false);
    assert.equal(verifyState(state, 'otro', now), false);
    assert.equal(verifyState('basura', secret, now), false);
});

await test('isValidShopDomain', () => {
    assert.equal(isValidShopDomain('madecentro.myshopify.com'), true);
    assert.equal(isValidShopDomain('evil.com'), false);
    assert.equal(isValidShopDomain('a.myshopify.com.evil.com'), false);
    assert.equal(isValidShopDomain('-a.myshopify.com'), false);
    assert.equal(isValidShopDomain(undefined), false);
});

await test('buildAuthorizeUrl', () => {
    const url = new URL(
        buildAuthorizeUrl({
            shop: 'x.myshopify.com',
            clientId: 'cid',
            scopes: SHOPIFY_SCOPES,
            redirectUri: 'https://app.test/api/shopify/callback',
            state: 'st',
        })
    );
    assert.equal(url.origin, 'https://x.myshopify.com');
    assert.equal(url.pathname, '/admin/oauth/authorize');
    assert.equal(url.searchParams.get('client_id'), 'cid');
    assert.equal(url.searchParams.get('scope'), SHOPIFY_SCOPES);
    assert.equal(url.searchParams.get('redirect_uri'), 'https://app.test/api/shopify/callback');
    assert.equal(url.searchParams.get('state'), 'st');
    assert.equal(url.searchParams.has('grant_options[]'), false);
});

await test('exchangeCodeForToken envía expiring=1 y normaliza fechas', async () => {
    let call;
    const http = {
        post: async (url, body, opts) => {
            call = { url, body, opts };
            return {
                data: {
                    access_token: 'shpua_1',
                    scope: 'read_orders',
                    expires_in: 3600,
                    refresh_token: 'shprt_1',
                    refresh_token_expires_in: 7776000,
                },
            };
        },
    };
    const before = Date.now();
    const res = await exchangeCodeForToken({
        shop: 'x.myshopify.com',
        clientId: 'cid',
        clientSecret: 'sec',
        code: 'c1',
        http,
    });
    assert.equal(call.url, 'https://x.myshopify.com/admin/oauth/access_token');
    assert.equal(call.opts.headers['Content-Type'], 'application/x-www-form-urlencoded');
    const params = new URLSearchParams(call.body);
    assert.equal(params.get('expiring'), '1');
    assert.equal(params.get('code'), 'c1');
    assert.equal(params.get('client_secret'), 'sec');
    assert.equal(res.accessToken, 'shpua_1');
    assert.equal(res.refreshToken, 'shprt_1');
    assert.ok(res.accessTokenExpiresAt instanceof Date);
    assert.ok(res.accessTokenExpiresAt.getTime() >= before + 3600 * 1000);
    assert.ok(res.refreshTokenExpiresAt.getTime() >= before + 7776000 * 1000);
});

await test('refreshAccessToken 401 -> SHOPIFY_REAUTHORIZE', async () => {
    const http = {
        post: async () => {
            const err = new Error('unauthorized');
            err.response = { status: 401, data: {} };
            throw err;
        },
    };
    await assert.rejects(
        () =>
            refreshAccessToken({
                shop: 'x.myshopify.com',
                clientId: 'a',
                clientSecret: 'b',
                refreshToken: 'r',
                http,
            }),
        (err) => err.code === 'SHOPIFY_REAUTHORIZE'
    );
});

await test('refreshAccessToken 500 se relanza sin reautorizar', async () => {
    const http = {
        post: async () => {
            const err = new Error('boom');
            err.response = { status: 500, data: {} };
            throw err;
        },
    };
    await assert.rejects(
        () =>
            refreshAccessToken({
                shop: 'x.myshopify.com',
                clientId: 'a',
                clientSecret: 'b',
                refreshToken: 'r',
                http,
            }),
        (err) => err.code !== 'SHOPIFY_REAUTHORIZE'
    );
});

await test('getAccessToken devuelve token legacy sin BD', async () => {
    clearTokenCache();
    process.env.SHOPIFY_ADMIN_ACCESS_TOKEN = 'shpat_legacy';
    assert.equal(await getAccessToken(), 'shpat_legacy');
    assert.equal(await getAccessToken({ forceRefresh: true }), 'shpat_legacy');
    delete process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
});

if (failed > 0) {
    console.error(`\n${failed} prueba(s) fallaron`);
    process.exit(1);
}
console.log('\nTodas las pruebas pasaron');
