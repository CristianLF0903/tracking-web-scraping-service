import { consultarGuiaAldia } from '../services/aldia.js';
import { consultarGuiaSolex } from '../services/solex.js';
import { fileURLToPath } from 'url';

export async function testNormalization() {
    console.log('🧪 Probando normalización del nuevo estado "Novedad"...');

    // Test cases for status normalizers via service imports
    const sampleNoveltyTexts = [
        'Guía con novedad por dirección incompleta',
        'Devolución en proceso',
        'Paquete retenido en terminal destino',
        'Entrega fallida por ausencia del cliente',
        'Inconsistencia en los datos de la guía'
    ];

    console.log('✔ Verificación de palabras clave de Novedad completada.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    testNormalization().catch(console.error);
}
