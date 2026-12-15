import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizarEstadoTCC, STATUS_17TRACK, mapStatus17track, parse17trackResponse, consultarGuiaTCC } from '../services/tcc.js';
import { FULFILLMENT_STATUSES } from '../models/Fulfillment.js';

const load = (n) => JSON.parse(readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const transit = () => load('17track_tcc_377980248.json');
const delivered = () => load('17track_tcc_377958569.json');

function testParseFixtures() {
    const r = parse17trackResponse(transit(), '377980248');
    assert.equal(r.estadoActual, 'En camino');
    assert.equal(r.estadoOriginal, 'Envío en Instalaciones TCC destino');
    assert.equal(r.fechaActualizacion, '2026-12-14T20:29:39-05:00');
    assert.equal(r.fechaEntrega, null);
    assert.equal(r.fechaEnvio, null);

    const d = parse17trackResponse(delivered(), '377958569');
    assert.equal(d.estadoActual, 'Entregado');
    assert.equal(d.fechaActualizacion, '2026-12-12T10:52:19-05:00');
    assert.equal(d.fechaEntrega, '2026-12-12T10:52:19-05:00');
}

function testParseNull() {
    assert.equal(parse17trackResponse({}, '1'), null);
    assert.equal(parse17trackResponse({ shipments: [] }, '1'), null);
    const a = transit(); a.shipments[0].code = 400;
    assert.equal(parse17trackResponse(a, '377980248'), null);
    const b = transit(); b.shipments[0].shipment = null;
    assert.equal(parse17trackResponse(b, '377980248'), null);
    const c = structuredClone(transit()); c.shipments[0].shipment.latest_status.status = 'NotFound';
    assert.equal(parse17trackResponse(c, '377980248'), null);
}

function testFallbackEvent() {
    const j = transit();
    const s = j.shipments[0].shipment;
    const ev = s.latest_event;
    delete s.latest_event;
    s.tracking.providers[0].events[0] = { ...ev, description: '  Fallback evento  ' };
    const r = parse17trackResponse(j, '377980248');
    assert.equal(r.estadoOriginal, 'Fallback evento');
    assert.equal(r.fechaActualizacion, ev.time_iso);
}

function testMapStatus() {
    assert.equal(mapStatus17track('InTransit', 'Mercancía no despachada por el remitente'), 'Enviado');
    assert.equal(mapStatus17track('InTransit', 'En proceso de entrega a través de aliado logístico'), 'En camino');
    assert.equal(mapStatus17track('Exception', 'x'), 'Novedad');
    assert.equal(mapStatus17track('Delivered', ''), 'Entregado');
    assert.equal(mapStatus17track('InfoReceived', ''), 'Enviado');
    assert.equal(mapStatus17track('Expired', ''), null);
    assert.equal(mapStatus17track('Expired', 'Envío devuelto'), 'Novedad');
    assert.equal(mapStatus17track('NotFound', 'algo'), null);
    assert.equal(mapStatus17track('Expired', 'x'), null);
    assert.equal(mapStatus17track(undefined, 'Envío en Instalaciones TCC destino'), null);
    assert.equal(mapStatus17track('Expired', 'Envío devuelto'), 'Novedad');
    assert.equal(mapStatus17track('Expired', 'Mercancía no despachada'), 'Enviado');
}

function testNormalizar() {
    assert.equal(normalizarEstadoTCC('Envío entregado al destinatario'), 'Entregado');
    assert.equal(normalizarEstadoTCC('Envío no entregado'), 'Novedad');
    assert.equal(normalizarEstadoTCC('Envío en Instalaciones TCC destino'), 'En camino');
    assert.equal(normalizarEstadoTCC('MERCANCÍA NO DESPACHADA'), 'Enviado');
    assert.equal(normalizarEstadoTCC(''), null);
}

function testContract() {
    for (const v of Object.values(STATUS_17TRACK)) assert.ok(FULFILLMENT_STATUSES.includes(v), v);
    const samples = [
        ['InTransit', 'Mercancía no despachada por el remitente'], ['InTransit', 'x'], ['Exception', 'x'],
        ['Delivered', ''], ['InfoReceived', ''], ['Expired', 'Envío devuelto'], ['OutForDelivery', '']
    ];
    for (const [s, d] of samples) {
        const v = mapStatus17track(s, d);
        if (v !== null) assert.ok(FULFILLMENT_STATUSES.includes(v), `${s}/${d} -> ${v}`);
    }
}

function testTextNeverDelivered() {
    assert.equal(mapStatus17track('InTransit', 'Mercancía entregada a aliado logístico'), 'En camino');
    assert.equal(mapStatus17track('Expired', 'Envío entregado al destinatario'), null);
    assert.equal(mapStatus17track('InTransit', 'Recibido en centro de distribución destino'), 'En camino');
}

// Fakes de navegador: emit(json) dispara los handlers 'response' registrados
function fakeBrowser({ responses = [], gotoReject = false } = {}) {
    const state = { closed: false, gotoCalled: false };
    let handler = null;
    const resp = (json) => ({
        url: () => 'https://t.17track.net/track/restapi',
        request: () => ({ method: () => 'POST' }),
        json: typeof json === 'function' ? json : async () => json
    });
    const page = {
        on: (ev, cb) => { if (ev === 'response') handler = cb; },
        goto: async () => {
            state.gotoCalled = true;
            responses.forEach((j, i) => setTimeout(() => handler?.(resp(j)), 5 + i * 5));
            if (gotoReject) throw new Error('goto boom');
        }
    };
    const context = { newPage: async () => page, close: async () => { state.closed = true; } };
    const browser = { createBrowserContext: async () => context };
    return { getBrowser: async () => browser, state };
}

async function testConsultarGuia() {
    const G = '377980248';
    const pending = transit();
    pending.shipments[0].state = 'Pending';

    // (a) Success -> resuelve rápido
    let f = fakeBrowser({ responses: [transit()] });
    let t0 = Date.now();
    let r = await consultarGuiaTCC(G, { timeoutMs: 20000, getBrowser: f.getBrowser });
    assert.equal(r.estadoActual, 'En camino');
    assert.ok(Date.now() - t0 < 1000, 'a: rápido');
    assert.equal(f.state.closed, true, 'a: close');

    // (b) json() lanza y luego respuesta válida
    f = fakeBrowser({ responses: [async () => { throw new Error('bad json'); }, transit()] });
    r = await consultarGuiaTCC(G, { timeoutMs: 20000, getBrowser: f.getBrowser });
    assert.equal(r.estadoActual, 'En camino');
    assert.equal(f.state.closed, true, 'b: close');

    // (c) nunca responde -> null al deadline (3000-1500)
    f = fakeBrowser();
    t0 = Date.now();
    r = await consultarGuiaTCC(G, { timeoutMs: 3000, getBrowser: f.getBrowser });
    let el = Date.now() - t0;
    assert.equal(r, null);
    assert.ok(el >= 1300 && el < 2500, `c: ${el}ms`);
    assert.equal(f.state.closed, true, 'c: close');

    // (d) state != Success -> lastParsed al deadline
    f = fakeBrowser({ responses: [pending] });
    t0 = Date.now();
    r = await consultarGuiaTCC(G, { timeoutMs: 3000, getBrowser: f.getBrowser });
    el = Date.now() - t0;
    assert.equal(r?.estadoActual, 'En camino');
    assert.ok(el >= 1300 && el < 2500, `d: ${el}ms`);
    assert.equal(f.state.closed, true, 'd: close');

    // (e) goto rechaza pero ya hay respuesta
    f = fakeBrowser({ responses: [transit()], gotoReject: true });
    r = await consultarGuiaTCC(G, { timeoutMs: 20000, getBrowser: f.getBrowser });
    assert.equal(r?.estadoActual, 'En camino');
    assert.equal(f.state.closed, true, 'e: close');

    // (f) presupuesto <= 0 -> null sin navegador
    let called = false;
    r = await consultarGuiaTCC(G, { timeoutMs: 1000, getBrowser: async () => { called = true; throw new Error('no'); } });
    assert.equal(r, null);
    assert.equal(called, false, 'f: getBrowser no llamado');

    // (g) state Success pero parse null (NotFound) -> null inmediato
    const nf = structuredClone(transit());
    nf.shipments[0].shipment.latest_status.status = 'NotFound';
    f = fakeBrowser({ responses: [nf] });
    t0 = Date.now();
    r = await consultarGuiaTCC(G, { timeoutMs: 10000, getBrowser: f.getBrowser });
    el = Date.now() - t0;
    assert.equal(r, null);
    assert.ok(el < 1000, `g: ${el}ms`);
    assert.equal(f.state.closed, true, 'g: close');
}

testParseFixtures();
testTextNeverDelivered();
await testConsultarGuia();
testParseNull();
testFallbackEvent();
testMapStatus();
testNormalizar();
testContract();
console.log('test_tcc: OK');
process.exit(0);
