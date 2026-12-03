import { Router } from 'express';
import { ensureDBConnection } from '../lib/mongodb.js';
import { requireShopifySession } from '../middlewares/shopifySession.js';
import { parseRange, getDashboardMetrics } from '../services/dashboard.js';
import { renderDashboardPage } from '../views/dashboardPage.js';

// ─── GET /app — página embebida en el admin de Shopify ───────────────────────
export const appPageRouter = Router();

appPageRouter.get('/', (_req, res) => {
    const store = process.env.SHOPIFY_STORE;
    const apiKey = process.env.SHOPIFY_CLIENT_ID;
    if (!store || !apiKey) {
        return res.status(500).type('text/plain').send('Faltan SHOPIFY_STORE o SHOPIFY_CLIENT_ID.');
    }
    // Solo se puede embeber en el admin de la tienda
    res.set('Content-Security-Policy', `frame-ancestors https://${store} https://admin.shopify.com;`);
    res.set('Cache-Control', 'no-store');
    return res.status(200).type('html').send(renderDashboardPage({ apiKey }));
});

// ─── GET /api/dashboard/metrics — KPIs (session token de App Bridge) ─────────
export const dashboardApiRouter = Router();

dashboardApiRouter.get('/metrics', requireShopifySession, ensureDBConnection, async (req, res) => {
    try {
        const range = parseRange(req.query);
        const data = await getDashboardMetrics(range);
        res.set('Cache-Control', 'private, no-store');
        return res.json({ success: true, data });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        console.error('Error en GET /api/dashboard/metrics:', error.message);
        return res.status(statusCode).json({ success: false, message: error.message });
    }
});
