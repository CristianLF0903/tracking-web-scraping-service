import mongoose from 'mongoose';

const orderProductSchema = new mongoose.Schema(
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

const addressSchema = new mongoose.Schema(
    {
        address1: { type: String, default: '' },
        address2: { type: String, default: '' },
        city: { type: String, default: '' },
        province: { type: String, default: '' },
        country: { type: String, default: '' },
    },
    { _id: false }
);

const orderSchema = new mongoose.Schema(
    {
        _id: { type: String, required: true }, // ID numérico de la orden en Shopify
        orderNumber: { type: String, required: true, index: true }, // Ej: "#1001120458"
        channel: {
            type: String,
            enum: ['pedidos_online', 'omnicanalidad'],
            default: 'pedidos_online',
            index: true,
        },
        deliveryMethod: { type: String, enum: ['shipping', 'pickup'], default: 'shipping', index: true },
        invoiceNumber: { type: String, default: 'Sin facturar', index: true },
        invoicedAt: { type: Date, default: null },
        invoiceCheckedAt: { type: Date, default: null }, // última vez que el cron revisó la factura (rotación)
        exxeGuideCheckedAt: { type: Date, default: null }, // última vez que el cron exxe-guides consultó Exxe (rotación)
        invoiceProgressReportedAt: { type: Date, default: null }, // cuándo se marcaron "En curso" en Shopify los FO abiertos al estar facturada
        invoiceProgressCheckedAt: { type: Date, default: null }, // última revisión del cron invoice-progress (rotación)
        invoiceProgressError: { type: String, default: '' },
        financialStatus: { type: String, default: '', index: true }, // Shopify order.financial_status (paid, pending, refunded...)
        total: { type: Number, default: 0 },
        discount: { type: Number, default: 0 },
        shopifyCreatedAt: { type: Date, default: null, index: true },
        cancelledAt: { type: Date, default: null, index: true }, // Shopify order.cancelled_at (null = no cancelada)
        customer: {
            name: { type: String, default: '' },
            firstName: { type: String, default: '' },
            lastName: { type: String, default: '' },
            document: { type: String, default: '', index: true },
            phone: { type: String, default: '' },
            email: { type: String, default: '' },
        },
        billingAddress: { type: addressSchema, default: () => ({}) },
        shippingAddress: { type: addressSchema, default: () => ({}) },
        payment: {
            method: { type: String, default: '' },
            processedAt: { type: Date, default: null },
        },
        products: { type: [orderProductSchema], default: [] },
        tags: { type: [String], default: [] },
        note: { type: String, default: '' }, // Shopify order.note
    },
    {
        timestamps: true,
        versionKey: false,
    }
);

orderSchema.index({ createdAt: -1 });
orderSchema.index({ invoiceNumber: 1, invoiceCheckedAt: 1 }); // cron sync-invoices: rotación
orderSchema.index({ tags: 1, invoiceNumber: 1, exxeGuideCheckedAt: 1 }); // cron exxe-guides: tag exxe-logistica + facturadas, rotación
orderSchema.index({ invoiceProgressReportedAt: 1, invoiceNumber: 1, invoiceProgressCheckedAt: 1 }); // cron invoice-progress: rotación

const Order = mongoose.models.Order || mongoose.model('Order', orderSchema);

export default Order;
