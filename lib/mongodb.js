import mongoose from 'mongoose';

const globalForMongoose = globalThis;

if (!globalForMongoose._mongooseCache) {
    globalForMongoose._mongooseCache = { conn: null, promise: null };
}

/**
 * Establece y reutiliza la conexión a MongoDB Atlas en entornos Serverless (Vercel) y locales.
 */
export async function connectDB() {
    const cache = globalForMongoose._mongooseCache;

    if (cache.conn && mongoose.connection.readyState === 1) {
        return cache.conn;
    }

    const uri = process.env.MONGODB_URI;
    if (!uri) {
        throw new Error('La variable de entorno MONGODB_URI no está configurada.');
    }

    if (!cache.promise) {
        mongoose.set('strictQuery', true);
        cache.promise = mongoose
            .connect(uri, {
                bufferCommands: false,
                maxPoolSize: 10,
                serverSelectionTimeoutMS: 10000,
            })
            .then((mongooseInstance) => mongooseInstance)
            .catch((err) => {
                cache.promise = null;
                throw err;
            });
    }

    cache.conn = await cache.promise;
    return cache.conn;
}

/**
 * Middleware Express para asegurar conexión activa a MongoDB antes de atender rutas de BD.
 */
export async function ensureDBConnection(_req, res, next) {
    try {
        await connectDB();
        return next();
    } catch (error) {
        console.error('Error conectando a MongoDB Atlas:', error.message);
        return res.status(503).json({
            success: false,
            message: 'No se pudo conectar a la base de datos MongoDB Atlas.',
            error: error.message,
        });
    }
}
