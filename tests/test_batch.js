import app from '../app.js';
import { fileURLToPath } from 'url';
import fs from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function formatMB(bytes) {
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

export async function testBatch() {
    console.log('🧪 Iniciando prueba de lote con medición de recursos...');

    const batchDataPath = path.join(__dirname, '../assets/batch_example.json');
    const batchPayload = JSON.parse(fs.readFileSync(batchDataPath, 'utf-8'));

    const server = app.listen(0);
    const address = server.address();
    const port = address.port;
    const url = `http://localhost:${port}/api/tracking/batch`;

    // ─── Obtener Token JWT ────────────────────────────────────────────────
    const tokenRes = await fetch(`http://localhost:${port}/api/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId: 'tracking_admin', clientSecret: 'tracking_secret_2026' }),
    });
    const tokenData = await tokenRes.json();
    const token = tokenData.token;

    // ─── Medición Inicial ──────────────────────────────────────────────────
    if (global.gc) global.gc(); // Forzar recolección de basura si está habilitado
    const initialMemory = process.memoryUsage();
    const initialCpu = process.cpuUsage();
    const startTime = performance.now();

    let maxRss = initialMemory.rss;
    let maxHeapUsed = initialMemory.heapUsed;

    // Muestreo de memoria pico durante la ejecución
    const memorySampler = setInterval(() => {
        const mem = process.memoryUsage();
        if (mem.rss > maxRss) maxRss = mem.rss;
        if (mem.heapUsed > maxHeapUsed) maxHeapUsed = mem.heapUsed;
    }, 150);

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify(batchPayload),
        });

        const endTime = performance.now();
        const finalCpu = process.cpuUsage(initialCpu);
        clearInterval(memorySampler);

        const status = response.status;
        const data = await response.json();
        const finalMemory = process.memoryUsage();

        const durationSeconds = (endTime - startTime) / 1000;
        const totalCpuMs = (finalCpu.user + finalCpu.system) / 1000;
        const itemCount = data.total || batchPayload.items.length;
        const avgDurationPerItem = (durationSeconds / itemCount).toFixed(2);
        const avgCpuMsPerItem = (totalCpuMs / itemCount).toFixed(2);

        console.log('\n======================================================');
        console.log('📊 RESUMEN DE RESPUESTA DE LA PETICIÓN');
        console.log('======================================================');
        console.log(`- Estado HTTP:        ${status}`);
        console.log(`- Total de guías:     ${itemCount}`);
        console.log(`- Exitosas:           ${data.successful}`);
        console.log(`- Fallidas:           ${data.failed}`);
        console.log(`- Concurrencia:       ${batchPayload.concurrency || 3}`);

        console.log('\n======================================================');
        console.log('⚡ MÉTRICAS DE RENDIMIENTO Y CONSUMO DE RECURSOS');
        console.log('======================================================');
        console.log(`⏱️  Tiempo Total Petición: ${durationSeconds.toFixed(2)} segundos`);
        console.log(`⏱️  Tiempo Promedio/Guía:  ${avgDurationPerItem} segundos`);
        console.log(`💻 CPU Total consumido:   ${(totalCpuMs / 1000).toFixed(2)} segundos (${totalCpuMs.toFixed(0)} ms)`);
        console.log(`💻 CPU Promedio/Guía:     ${avgCpuMsPerItem} ms`);

        console.log('\n🧠 Consumo de Memoria RAM (Node.js Process):');
        console.log(`- RAM Inicial (RSS):     ${formatMB(initialMemory.rss)} (Heap: ${formatMB(initialMemory.heapUsed)})`);
        console.log(`- RAM Final (RSS):       ${formatMB(finalMemory.rss)} (Heap: ${formatMB(finalMemory.heapUsed)})`);
        console.log(`- RAM Pico (RSS):        ${formatMB(maxRss)}`);
        console.log(`- Heap Pico Usado:       ${formatMB(maxHeapUsed)}`);
        console.log(`- Incremento RAM (Delta):${formatMB(Math.max(0, finalMemory.rss - initialMemory.rss))}`);
        console.log(`- Est. RAM Prom./Guía:   ${formatMB((maxRss - initialMemory.rss) / itemCount)}`);
        console.log('======================================================\n');

        if (status === 200 && data.success && Array.isArray(data.results) && data.total === batchPayload.items.length) {
            console.log('✔ Test Batch finalizado correctamente.');
        } else {
            throw new Error(`Prueba de lote falló en validación de respuesta. Status: ${status}`);
        }
    } finally {
        clearInterval(memorySampler);
        server.close();
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    testBatch().catch((err) => {
        console.error('Error ejecutando testBatch:', err);
        process.exit(1);
    });
}
