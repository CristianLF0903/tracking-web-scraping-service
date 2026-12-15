import mongoose from 'mongoose';

export const FULFILLMENT_STATUSES = [
    'Preparando',
    'Enviado',
    'En camino',
    'Entregado',
    'Novedad',
];

const fulfillmentProductSchema = new mongoose.Schema(
    {
        productId: { type: String, default: '' },
        variantId: { type: String, default: '' },
        name: { type: String, default: '' },
        sku: { type: String, default: '' },
        barcode: { type: String, default: '' },
        vendor: { type: String, default: '' },
        quantity: { type: Number, default: 0 },
        urlImg: { type: String, default: '' },
    },
    { _id: false }
);

const fulfillmentSchema = new mongoose.Schema(
    {
        orderId: { type: String, ref: 'Order', required: true, index: true },
        shopifyFulfillmentId: { type: String, default: null },
        status: {
            type: String,
            enum: FULFILLMENT_STATUSES,
            default: 'Preparando',
            index: true,
        },
        trackingCompany: { type: String, default: '' },
        trackingNumber: { type: String, default: '', index: true },
        trackingUrl: { type: String, default: '' },
        products: { type: [fulfillmentProductSchema], default: [] },
        fulfillmentCreatedAt: { type: Date, default: null },
        lastCarrierUpdateAt: { type: Date, default: null },
        lastCarrierOriginalStatus: { type: String, default: '' },
        lastShopifyCheckAt: { type: Date, default: null }, // última vez que el cron consultó Shopify (rotación)
        lastCarrierCheckAt: { type: Date, default: null }, // última vez que el cron consultó la transportadora (rotación)
        lastCarrierError: { type: String, default: '' }, // '', 'no_data', 'timeout' o mensaje de error de la última consulta
        lastCarrierErrorAt: { type: Date, default: null },
        trackingCarrierKey: { type: String, default: null }, // clave de scraper resuelta (cache)
        trackingGroup: { type: String, enum: ['http', 'browser', 'none', null], default: null }, // null = sin clasificar
        noveltySeq: { type: Number, default: 0 }, // contador de novedades (clave de dedupe de notificaciones)
    },
    {
        timestamps: true,
        versionKey: false,
    }
);

fulfillmentSchema.index({ fulfillmentCreatedAt: -1 }); // panel: rango por fecha de envío
fulfillmentSchema.index({ status: 1, lastShopifyCheckAt: 1 }); // cron complete-orders: rotación
fulfillmentSchema.index({ status: 1, lastCarrierCheckAt: 1 }); // cron tracking-sync: rotación
fulfillmentSchema.index({ trackingGroup: 1, status: 1, lastCarrierCheckAt: 1 }); // cron tracking-sync: selección por grupo

// Permite múltiples registros en "Preparando" con shopifyFulfillmentId = null,
// mientras garantiza unicidad cuando el fulfillment ya existe en Shopify.
fulfillmentSchema.index(
    { shopifyFulfillmentId: 1 },
    {
        unique: true,
        partialFilterExpression: { shopifyFulfillmentId: { $type: 'string' } },
    }
);

// Si cambia la transportadora o la URL de tracking, fuerza reclasificar el grupo
// de tracking en el próximo tracking-sync.
fulfillmentSchema.pre('save', function () {
    if (!this.isNew && (this.isModified('trackingCompany') || this.isModified('trackingUrl'))) {
        this.trackingGroup = null;
        this.trackingCarrierKey = null;
    }
});

const Fulfillment = mongoose.models.Fulfillment || mongoose.model('Fulfillment', fulfillmentSchema);

export default Fulfillment;
