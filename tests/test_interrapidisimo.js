import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
    INTER_17TRACK_CODE,
    consultarGuiaInterRapidisimo,
    normalizarEstado,
    parseInterDate,
    parseInterResult,
    parseTimelineTexto,
} from '../services/interrapidisimo.js';
import { mapStatus17track, parse17trackResponse } from '../services/track17.js';

const fixture = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));

function fakeBrowser(responses = []) {
    const state = { urls: [], closed: false };
    let handler = null;
    const resp = (json) => ({
        url: () => 'https://t.17track.net/track/restapi',
        request: () => ({ method: () => 'POST' }),
        json: async () => json,
    });
    const page = {
        on: (ev, cb) => { if (ev === 'response') handler = cb; },
        goto: async (url) => {
            state.urls.push(url);
            responses.forEach((j, i) => setTimeout(() => handler?.(resp(j)), 5 + i * 5));
        },
        isClosed: () => false,
        title: async () => 'x',
        url: () => 'https://t.17track.net/es#nums=1',
        $: async () => null,
    };
    const context = { newPage: async () => page, close: async () => { state.closed = true; } };
    const browser = { createBrowserContext: async () => context };
    return { getBrowser: async () => browser, state };
}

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

    // 17track: parse
    const cancelado = fixture('inter_17track_cancelado.json');
    const delivered = fixture('inter_17track_delivered.json');
    const pc = parse17trackResponse(cancelado, '230018993792');
    assert.equal(pc.estadoActual, 'Novedad');
    assert.equal(pc.estadoOriginal, 'Envío cancelado');
    assert.equal(pc.fechaActualizacion, '2026-11-20T17:45:27-05:00');
    assert.equal(pc.fechaEntrega, null);
    const pd = parse17trackResponse(delivered, '700214202044');
    assert.equal(pd.estadoActual, 'Entregado');
    assert.equal(pd.fechaEntrega, '2026-12-10T16:54:28-05:00');
    assert.equal(parse17trackResponse({ shipments: [{ code: 100, number: '1', state: 'Success' }] }, '1'), null);
    assert.equal(mapStatus17track('InTransit', 'Recibimos tú envío'), 'Enviado');

    // consultarGuiaInterRapidisimo con navegador simulado
    const directoNoCall = async () => { throw new Error('directo no debe llamarse'); };
    let f = fakeBrowser([delivered]);
    let rr = await consultarGuiaInterRapidisimo('700214202044', { env: {}, directo: directoNoCall, getBrowser: f.getBrowser, timeoutMs: 4000 });
    assert.equal(rr.estadoActual, 'Entregado');
    assert.equal(INTER_17TRACK_CODE, 100491);
    assert.ok(f.state.urls[0].includes('fc=100491'), f.state.urls[0]);
    assert.ok(f.state.urls[0].includes('nums=700214202044'), f.state.urls[0]);
    assert.equal(f.state.closed, true);

    // sin datos en Vercel: null y sin respaldo directo
    let calls = 0;
    const directo = async () => { calls++; return { estadoActual: 'Enviado' }; };
    f = fakeBrowser();
    rr = await consultarGuiaInterRapidisimo('1', { env: { VERCEL: '1' }, directo, getBrowser: f.getBrowser, timeoutMs: 2000 });
    assert.equal(rr, null);
    assert.equal(calls, 0);

    // sin datos fuera de Vercel: respaldo directo una vez
    f = fakeBrowser();
    rr = await consultarGuiaInterRapidisimo('1', { env: {}, directo, getBrowser: f.getBrowser, timeoutMs: 2000 });
    assert.deepEqual(rr, { estadoActual: 'Enviado' });
    assert.equal(calls, 1);

    console.log('✔ Interrapidisimo OK');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    testInterrapidisimo().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
