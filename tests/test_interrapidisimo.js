import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
    normalizarEstado,
    parseInterDate,
    parseInterResult,
    parseTimelineTexto,
} from '../services/interrapidisimo.js';

const GUIA = {
    numeroGuia: '230019001569',
    fechaCreacion: '2026-11-25T11:03:22',
    estadoGuia: 'Entregamos tu envío',
    idEstadoGuia: 7,
};

const TRACKING = {
    resultado: {
        tracking: [
            { etapa: 1, nombreEtapa: 'Recibimos tu envío', fechaEtapa: '11/25/2026 11:03:22' },
            { etapa: 6, nombreEtapa: 'Entregamos tu envío', fechaEtapa: '11/27/2026 20:29:00' },
        ],
    },
};

export async function testInterrapidisimo() {
    // normalizarEstado
    assert.equal(normalizarEstado('Entregamos tu envío'), 'Entregado');
    assert.equal(normalizarEstado('Recibimos tu envío'), 'Enviado');
    assert.equal(normalizarEstado('En reparto'), 'En camino');
    assert.equal(normalizarEstado('Viajando al destino'), 'En camino');
    assert.equal(normalizarEstado('En bodega de origen'), 'En camino');
    assert.equal(normalizarEstado('Recoge en oficina'), 'En camino');
    assert.equal(normalizarEstado('Devolución al remitente'), 'Novedad');
    assert.equal(normalizarEstado('No pudimos entregar'), 'Novedad');
    assert.equal(normalizarEstado(''), 'En camino');
    assert.equal(normalizarEstado(null), 'En camino');

    // parseInterDate (hora Colombia UTC-5)
    assert.equal(parseInterDate('2026-11-25T11:03:22'), '2026-11-25T16:03:22.000Z');
    assert.equal(parseInterDate('06/15/2024 16:30:06'), '2024-06-15T21:30:06.000Z');
    assert.equal(parseInterDate(null), null);
    assert.equal(parseInterDate('basura'), null);

    // parseInterResult
    const r = parseInterResult(GUIA, TRACKING);
    assert.equal(r.estadoActual, 'Entregado');
    assert.equal(r.estadoOriginal, 'Entregamos tu envío');
    assert.equal(r.fechaEnvio, '2026-11-25T16:03:22.000Z');
    assert.equal(r.fechaEntrega, '2026-11-28T01:29:00.000Z');
    assert.equal(r.fechaActualizacion, '2026-11-28T01:29:00.000Z');

    // Sin tracking: En camino, sin fechaEntrega
    const enReparto = parseInterResult({ ...GUIA, estadoGuia: 'En reparto', idEstadoGuia: 5 }, null);
    assert.equal(enReparto.estadoActual, 'En camino');
    assert.equal(enReparto.fechaEntrega, null);
    assert.equal(enReparto.fechaActualizacion, null);

    // Guía nula
    assert.equal(parseInterResult(null, TRACKING), null);

    // parseTimelineTexto
    const texto = [
        'Recibimos tu envío',
        '25/11/2026',
        '11:03 a. m.',
        'Entregamos tu envío',
        '27/11/2026',
        '8:29 p. m.',
    ].join('\n');
    assert.deepEqual(parseTimelineTexto(texto), {
        resultado: {
            tracking: [
                { etapa: 1, nombreEtapa: 'Recibimos tu envío', fechaEtapa: '11/25/2026 11:03:00' },
                { etapa: 2, nombreEtapa: 'Entregamos tu envío', fechaEtapa: '11/27/2026 20:29:00' },
            ],
        },
    });
    assert.equal(parseTimelineTexto('sin fechas'), null);
    assert.equal(parseTimelineTexto(''), null);

    // Round trip: timeline -> parseInterResult
    const rt = parseInterResult(GUIA, parseTimelineTexto(texto));
    assert.equal(rt.fechaEntrega, '2026-11-28T01:29:00.000Z');

    console.log('✔ Interrapidisimo OK');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    testInterrapidisimo().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
