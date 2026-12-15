import assert from 'node:assert/strict';
import Event from '../models/Event.js';
import { decideUpdate, isBrowserLaunchError, resultBucket, carrierErrorPatch, tallyByCarrier } from '../services/trackingSync.js';
import { resolveCarrierKey, carrierGroup, isUnsupportedOnVercel, consultarPorTransportadora, aliasTransportadora, TRANSPORTADORAS_VALIDAS } from '../services/trackingDispatcher.js';

function testDecideUpdate() {
    const f = (status, orig = '') => ({ status, lastCarrierOriginalStatus: orig });
    assert.equal(decideUpdate(f('En camino', 'A'), { estadoActual: 'En camino', estadoOriginal: 'A' }).reason, 'unchanged');
    assert.equal(decideUpdate(f('En camino', 'A'), { estadoActual: 'En camino', estadoOriginal: 'B' }).update, true);
    assert.deepEqual(
        decideUpdate(f('Entregado'), { estadoActual: 'En camino', estadoOriginal: 'x' }),
        { update: false, status: 'En camino', reason: 'final' }
    );
    assert.equal(decideUpdate(f('Novedad'), { estadoActual: 'En camino', estadoOriginal: 'x' }).update, true);
    assert.equal(decideUpdate(f('En camino'), { estadoActual: 'Enviado', estadoOriginal: 'x' }).reason, 'backwards');
    assert.equal(decideUpdate(f('Enviado'), { estadoActual: 'Perdido' }).reason, 'invalid_status');
    assert.equal(decideUpdate(f('Enviado'), null).reason, 'no_data');
}

function testResolveCarrierKey() {
    assert.equal(resolveCarrierKey('COORDINADORA', ''), 'coordinadora');
    assert.equal(resolveCarrierKey('Servientrega', ''), 'servientrega');
    assert.equal(resolveCarrierKey('Envía', ''), 'envia');
    assert.equal(resolveCarrierKey('Rápido Ochoa', ''), 'rapidoochoa');
    assert.equal(resolveCarrierKey('Inter Rapidísimo', ''), 'interrapidisimo');
    assert.equal(carrierGroup('interrapidisimo'), 'browser');
    assert.equal(resolveCarrierKey('', 'https://www.coordinadora.com/rastrear/?guia=1'), 'coordinadora');
    assert.equal(carrierGroup('envia'), 'http');
    assert.equal(carrierGroup('tcc'), 'browser');
    assert.equal(carrierGroup('x'), null);
    assert.equal(resolveCarrierKey('Solexapp', ''), 'exxe');
    assert.equal(resolveCarrierKey('Exxe Logística', ''), 'exxe');
    assert.equal(carrierGroup('exxe'), 'http');
    assert.equal(aliasTransportadora('solexapp'), 'exxe');
    assert.equal(aliasTransportadora('exxe'), 'exxe');
    assert.ok(TRANSPORTADORAS_VALIDAS.includes('exxe'));
    // Aldía deshabilitada (captcha Turnstile): sin grupo, no se consulta, pero la clave se resuelve
    assert.equal(carrierGroup('aldia'), null);
    assert.equal(resolveCarrierKey('Aldía', ''), 'aldia');
}

function testBrowserLaunchError() {
    assert.equal(isBrowserLaunchError(new Error('Failed to launch the browser process')), true);
    assert.equal(isBrowserLaunchError(new Error('Could not find Chrome (ver. 120)')), true);
    assert.equal(isBrowserLaunchError(new Error('Navigation timeout of 30000 ms exceeded')), false);
    assert.equal(isBrowserLaunchError(new Error('selector .browser-table not found')), false);
}

function testEventSources() {
    const ev = new Event({ orderId: '1', type: 'STATUS_CHANGED', source: 'cron_tracking' });
    assert.equal(ev.validateSync(), undefined);
}

async function testUnsupportedOnVercel() {
    const vercel = { VERCEL: '1' };
    assert.equal(isUnsupportedOnVercel('transprensa', vercel), true);
    assert.equal(isUnsupportedOnVercel('interrapidisimo', vercel), true);
    assert.equal(isUnsupportedOnVercel('coordinadora', vercel), false);
    assert.equal(isUnsupportedOnVercel('interrapidisimo', {}), false);
    // Aldía deshabilitada en todos los entornos
    assert.equal(await consultarPorTransportadora('123', 'aldia'), null);
    const prev = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
        assert.equal(await consultarPorTransportadora('123', 'interrapidisimo'), null);
    } finally {
        if (prev === undefined) delete process.env.VERCEL; else process.env.VERCEL = prev;
    }
}

function testResultBucket() {
    assert.equal(resultBucket('updated', 'changed'), 'updated');
    assert.equal(resultBucket('unchanged', 'unchanged'), 'unchanged');
    assert.equal(resultBucket('unchanged', 'no_data'), 'noData');
    assert.equal(resultBucket('error', 'boom'), 'error');
    assert.equal(resultBucket('error', 'timeout'), 'timeout');
    assert.equal(resultBucket('skipped', 'browser_unavailable'), 'skipped');
    assert.equal(resultBucket('unchanged', 'invalid_status'), 'error');
}

function testCarrierErrorPatch() {
    const d = new Date('2026-12-15T00:00:00Z');
    assert.deepEqual(carrierErrorPatch('error', 'timeout', d), { lastCarrierError: 'timeout', lastCarrierErrorAt: d });
    assert.deepEqual(carrierErrorPatch('unchanged', 'no_data', d), { lastCarrierError: 'no_data', lastCarrierErrorAt: d });
    assert.deepEqual(carrierErrorPatch('unchanged', 'invalid_status', d), { lastCarrierError: 'invalid_status', lastCarrierErrorAt: d });
    const clear = { lastCarrierError: '', lastCarrierErrorAt: null };
    assert.deepEqual(carrierErrorPatch('updated', 'changed', d), clear);
    assert.deepEqual(carrierErrorPatch('unchanged', 'unchanged', d), clear);
    assert.deepEqual(carrierErrorPatch('skipped', 'browser_unavailable', d), {});
    assert.equal(carrierErrorPatch('error', 'x'.repeat(500), d).lastCarrierError.length, 300);
}

function testTallyByCarrier() {
    const z = { updated: 0, unchanged: 0, noData: 0, error: 0, timeout: 0, skipped: 0 };
    const out = tallyByCarrier([
        { carrier: 'tcc', action: 'updated', reason: 'changed' },
        { carrier: 'tcc', action: 'error', reason: 'timeout' },
        { carrier: 'tcc', action: 'unchanged', reason: 'no_data' },
        { carrier: 'envia', action: 'unchanged', reason: 'unchanged' },
        { carrier: 'envia', action: 'error', reason: 'boom' },
        { carrier: 'envia', action: 'unchanged', reason: 'invalid_status' },
        { carrier: null, action: 'skipped', reason: 'no_carrier' }
    ]);
    assert.deepEqual(out.tcc, { ...z, updated: 1, timeout: 1, noData: 1 });
    assert.deepEqual(out.envia, { ...z, unchanged: 1, error: 2 });
    assert.deepEqual(out.none, { ...z, skipped: 1 });
}

testEventSources();
testResultBucket();
testCarrierErrorPatch();
testTallyByCarrier();
testBrowserLaunchError();
testDecideUpdate();
testResolveCarrierKey();
await testUnsupportedOnVercel();
console.log('test_tracking_sync: OK');
process.exit(0);
