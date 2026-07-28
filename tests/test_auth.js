import app from '../app.js';
import { fileURLToPath } from 'url';

export async function testAuth() {
    console.log('🧪 Probando autenticación JWT y Middleware...');

    const server = app.listen(0);
    const address = server.address();
    const port = address.port;
    const baseUrl = `http://localhost:${port}`;

    try {
        // 1. Petición sin token a ruta protegida
        const unauthRes = await fetch(`${baseUrl}/api/tracking/123/aldia`);
        console.log(`- GET /api/tracking sin token -> Status HTTP: ${unauthRes.status}`);
        if (unauthRes.status !== 401) {
            throw new Error(`Se esperaba status 401 sin token, pero se obtuvo ${unauthRes.status}`);
        }

        // 2. Solicitar token con credenciales incorrectas
        const badAuthRes = await fetch(`${baseUrl}/api/auth/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId: 'wrong_id', clientSecret: 'wrong_secret' }),
        });
        console.log(`- POST /api/auth/token con credenciales inválidas -> Status HTTP: ${badAuthRes.status}`);
        if (badAuthRes.status !== 401) {
            throw new Error(`Se esperaba status 401 con credenciales incorrectas, pero se obtuvo ${badAuthRes.status}`);
        }

        // 3. Solicitar token con credenciales válidas
        const authRes = await fetch(`${baseUrl}/api/auth/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId: 'tracking_admin', clientSecret: 'tracking_secret_2026' }),
        });
        const authData = await authRes.json();
        console.log(`- POST /api/auth/token con credenciales válidas -> Status HTTP: ${authRes.status}`);

        if (authRes.status !== 200 || !authData.token) {
            throw new Error('No se pudo obtener el token JWT de autenticación.');
        }

        console.log(`✔ Token JWT obtenido exitosamente (primeros 20 caracteres): ${authData.token.substring(0, 20)}...`);

        // 4. Petición con token válido a ruta protegida
        const authReqRes = await fetch(`${baseUrl}/api/tracking/123/aldia`, {
            headers: { Authorization: `Bearer ${authData.token}` },
        });

        console.log(`- GET /api/tracking con token -> Status HTTP: ${authReqRes.status}`);
        if (authReqRes.status === 401) {
            throw new Error('El servidor rechazó el token JWT válido.');
        }

        console.log('✔ Pruebas de autenticación JWT completadas con éxito!');
    } finally {
        server.close();
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    testAuth().catch((err) => {
        console.error('Error en testAuth:', err);
        process.exit(1);
    });
}
