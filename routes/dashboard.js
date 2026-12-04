import { Router } from 'express';
import { ensureDBConnection } from '../lib/mongodb.js';
import { requireShopifySession } from '../middlewares/shopifySession.js';
import {
    parseRange,
    getDashboardMetrics,
    exportDataset,
    parseExportFilters,
    searchShipments,
    getShipmentHistory,
} from '../services/dashboard.js';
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

// ─── GET /api/dashboard/export/:dataset — CSV completo (shipments|novelty|stuck|billing)
dashboardApiRouter.get('/export/:dataset', requireShopifySession, ensureDBConnection, async (req, res) => {
    try {
        const range = parseRange(req.query);
        const { csv, count, truncated } = await exportDataset(req.params.dataset, range, {}, parseExportFilters(req.query));
        const day = new Date().toISOString().slice(0, 10);
        res.set('Cache-Control', 'private, no-store');
        res.set('X-Row-Count', String(count));
        res.set('X-Truncated', String(truncated));
        res.set('Content-Disposition', `attachment; filename="${req.params.dataset}-${day}.csv"`);
        return res.status(200).type('text/csv; charset=utf-8').send(csv);
    } catch (error) {
        const statusCode = error.statusCode || 500;
        console.error('Error en GET /api/dashboard/export:', error.message);
        return res.status(statusCode).json({ success: false, message: error.message });
    }
});

// ─── GET /api/dashboard/shipments?q= — buscar guía o pedido ──────────────────
dashboardApiRouter.get('/shipments', requireShopifySession, ensureDBConnection, async (req, res) => {
    try {
        const data = await searchShipments(req.query.q);
        res.set('Cache-Control', 'private, no-store');
        return res.json({ success: true, data });
    } catch (error) {
        console.error('Error en GET /api/dashboard/shipments:', error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

// ─── GET /api/dashboard/shipments/:id/events — historial de la guía ──────────
dashboardApiRouter.get('/shipments/:id/events', requireShopifySession, ensureDBConnection, async (req, res) => {
    try {
        const data = await getShipmentHistory(req.params.id);
        res.set('Cache-Control', 'private, no-store');
        return res.json({ success: true, data });
    } catch (error) {
        const statusCode = error.statusCode || 500;
        console.error('Error en GET /api/dashboard/shipments/:id/events:', error.message);
        return res.status(statusCode).json({ success: false, message: error.message });
    }
});
