import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import trackingRoutes from './routes/tracking.js';
import authRoutes from './routes/auth.js';
import ordersRoutes from './routes/orders.js';
import fulfillmentsRoutes from './routes/fulfillments.js';
import cronRoutes from './routes/cron.js';
import shopifyAuthRoutes from './routes/shopifyAuth.js';
import whatsappWebhookRoutes from './routes/whatsappWebhook.js';
import { appPageRouter, dashboardApiRouter } from './routes/dashboard.js';
import { verifyCronSecret, verifyToken, verifyTokenOrApiKey } from './middlewares/auth.js';
import { ensureDBConnection } from './lib/mongodb.js';

const app = express();

// ─── Middlewares ──────────────────────────────────────────────────────────────
app.use(cors());
app.use(morgan('dev'));
app.use(
    express.json({
        // Body crudo para validar la firma del webhook de WhatsApp
        verify: (req, _res, buf) => {
            req.rawBody = buf;
        },
    })
);
app.use(express.urlencoded({ extended: true }));

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/tracking', verifyToken, trackingRoutes);
app.use('/api/orders', verifyTokenOrApiKey, ensureDBConnection, ordersRoutes);
app.use('/api/fulfillments', verifyTokenOrApiKey, ensureDBConnection, fulfillmentsRoutes);
app.use('/api/shopify', ensureDBConnection, shopifyAuthRoutes);
app.use('/api/whatsapp', whatsappWebhookRoutes);
app.use('/api/dashboard', dashboardApiRouter);
app.use('/app', appPageRouter);
app.use('/api/cron', verifyCronSecret, ensureDBConnection, cronRoutes);

// ─── Health check ─────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── 404 handler ──────────────────────────────────────────────────────────────
app.use((_req, res) => {
    res.status(404).json({ success: false, message: 'Ruta no encontrada' });
});

// ─── Global error handler ─────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
    console.error(err.stack);
    res.status(500).json({ success: false, message: 'Error interno del servidor', error: err.message });
});

export default app;
