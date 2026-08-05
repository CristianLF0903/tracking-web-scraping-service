import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
import app from './app.js';
import { isDebugMode } from './utils/browser.js';

const PORT = process.env.PORT || 3000;

const server = app.listen(PORT, () => {
    const addr = server.address();
    const host = addr && addr.address && (addr.address === '::' || addr.address === '0.0.0.0') ? 'localhost' : (addr && addr.address) || 'localhost';
    const port = (addr && addr.port) || PORT;
    const baseUrl = process.env.SERVICE_URL || `http://${host}:${port}`;

    console.log(`🚀 Servidor corriendo en ${baseUrl}`);
    if (isDebugMode()) {
        console.log(`🐛 Modo DEBUG activado: los navegadores se abrirán con interfaz gráfica (headless: false)`);
    }
    console.log(`   Health check: ${baseUrl}/health`);
    console.log(`   Auth API:     ${baseUrl}/api/auth/token`);
    console.log(`   Tracking API: ${baseUrl}/api/tracking`);
});

