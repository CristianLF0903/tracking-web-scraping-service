import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
    domainKey,
    lookupByKey,
    resolveCarrierFromUrl,
    getCarrierDictionary,
    DEFAULT_CARRIERS,
    carrierKey,
    canonicalCarrierName,
    normalizeCarrierName,
} from '../lib/carriers.js';
import { resolveScraperKey } from '../services/trackingDispatcher.js';

export async function testCarriers() {
    assert.equal(domainKey('https://www.coordinadora.com/x'), 'coordinadora');
    assert.equal(domainKey('solexapp.exxe.com.co'), 'solexapp.exxe');
    assert.equal(domainKey('envia.co'), 'envia');
    assert.equal(domainKey('tcc.com.co'), 'tcc');
    assert.equal(domainKey('https://www.servientrega.com/rastreo?guia=1'), 'servientrega');
    assert.equal(domainKey(''), '');

    assert.equal(lookupByKey(DEFAULT_CARRIERS, 'tracking.coordinadora').name, 'Coordinadora');
    assert.equal(lookupByKey(DEFAULT_CARRIERS, 'solexapp.exxe').name, 'Exxe');
    assert.equal(lookupByKey(DEFAULT_CARRIERS, 'eorders.mabempresa').scraperKey, 'mabe');
    assert.equal(lookupByKey(DEFAULT_CARRIERS, 'desconocida'), null);

    // Sin BD conectada: usa DEFAULT_CARRIERS sin colgarse.
    assert.equal(await getCarrierDictionary(), DEFAULT_CARRIERS);
    assert.deepEqual(await resolveCarrierFromUrl('https://www.tcc.com.co/x'), {
        key: 'tcc', name: 'TCC', scraperKey: 'tcc',
    });
    assert.deepEqual(await resolveCarrierFromUrl('https://www.glecolombia.com/es'), {
        key: 'glecolombia', name: 'TCC', scraperKey: 'tcc',
    });
    assert.equal((await resolveCarrierFromUrl('https://www.veloenvios.com/')).scraperKey, 'veloenvios');
    assert.equal((await resolveCarrierFromUrl('https://transprensa.com/')).scraperKey, 'transprensa');
    assert.equal(canonicalCarrierName('tcc', DEFAULT_CARRIERS), 'TCC');
    assert.equal((await resolveCarrierFromUrl('https://interrapidisimo.com/')).scraperKey, 'interrapidisimo');
    assert.equal(await resolveCarrierFromUrl('https://unknown.example.com'), null);
    // resolveScraperKey: coincidencia con scraperKey null no cae al fallback por palabras clave.
    assert.equal(await resolveScraperKey(undefined, 'https://www.interrapidisimo.com/x'), 'interrapidisimo');
    assert.equal(await resolveScraperKey(undefined, 'https://www.coordinadora.com/x'), 'coordinadora');
    assert.equal(await resolveScraperKey('Mabe', undefined), 'mabe');
    // carrierKey / canonicalCarrierName / normalizeCarrierName
    assert.equal(carrierKey('Inter Rapidísimo'), 'interrapidisimo');
    assert.equal(canonicalCarrierName('INTER RAPIDISIMO', DEFAULT_CARRIERS), 'Inter Rapidísimo');
    assert.equal(canonicalCarrierName('inter rapidísimo ', DEFAULT_CARRIERS), 'Inter Rapidísimo');
    assert.equal(canonicalCarrierName('propio', DEFAULT_CARRIERS), 'Propio');
    assert.equal(canonicalCarrierName('PROPIO', DEFAULT_CARRIERS), 'Propio');
    assert.equal(canonicalCarrierName('rápido express', DEFAULT_CARRIERS), 'Rápido Express');
    assert.equal(canonicalCarrierName('', DEFAULT_CARRIERS), '');
    assert.equal(canonicalCarrierName(null, DEFAULT_CARRIERS), '');
    assert.equal(canonicalCarrierName(undefined, DEFAULT_CARRIERS), '');
    assert.equal(canonicalCarrierName('MI TRANSPORTE', [{ key: 'mitransporte', name: 'Mi Transporte S.A.' }]), 'Mi Transporte S.A.');
    assert.equal(await normalizeCarrierName('COORDINADORA'), 'Coordinadora');
    console.log('✔ Diccionario de transportadoras OK');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    testCarriers().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
