import mongoose from 'mongoose';

const carrierSchema = new mongoose.Schema(
    {
        // Host sin "www." ni TLD, en minúsculas (ej. 'coordinadora', 'solexapp.exxe').
        key: { type: String, required: true, unique: true, lowercase: true, trim: true },
        // Host original (informativo).
        domain: { type: String, default: '' },
        // Nombre a mostrar; se guarda en Fulfillment.trackingCompany.
        name: { type: String, required: true, trim: true },
        // Clave de TRANSPORTADORAS_VALIDAS o null si no hay scraper.
        scraperKey: { type: String, default: null },
        active: { type: Boolean, default: true },
    },
    { timestamps: true, collection: 'carriers' }
);

const Carrier = mongoose.models.Carrier || mongoose.model('Carrier', carrierSchema);

export default Carrier;
