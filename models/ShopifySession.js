import mongoose from 'mongoose';

// Sesión OAuth de Shopify (token offline con expiración). _id = dominio de la tienda.
const shopifySessionSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true }, // Ej: "madecentro.myshopify.com"
        accessToken: { type: String, required: true },
        accessTokenExpiresAt: { type: Date, default: null },
        refreshToken: { type: String, default: '' },
        refreshTokenExpiresAt: { type: Date, default: null },
        scope: { type: String, default: '' },
        refreshLockUntil: { type: Date, default: null }, // lock para no refrescar en paralelo
        installedAt: { type: Date, default: Date.now },
    },
    { collection: 'shopify_sessions', timestamps: true, versionKey: false }
);

const ShopifySession =
    mongoose.models.ShopifySession || mongoose.model('ShopifySession', shopifySessionSchema);

export default ShopifySession;
