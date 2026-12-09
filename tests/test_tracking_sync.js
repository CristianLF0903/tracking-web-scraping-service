import assert from 'node:assert/strict';
import Event from '../models/Event.js';
import { decideUpdate, isBrowserLaunchError } from '../services/trackingSync.js';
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

testEventSources();
testBrowserLaunchError();
testDecideUpdate();
testResolveCarrierKey();
await testUnsupportedOnVercel();
console.log('test_tracking_sync: OK');
process.exit(0);
