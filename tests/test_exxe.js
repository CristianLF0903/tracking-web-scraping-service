import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
    normalizarEstado,
    parseExxeDate,
    parseExxeTracking,
    buildExxeTrackingUrl,
} from '../services/exxe.js';
import {
    parseExxeDeliveryProfiles,
    isExxeFulfillmentOrder,
    selectExxeFulfillmentOrders,
    DEFAULT_EXXE_DELIVERY_PROFILES,
    chooseExxeFulfillmentOrders,
} from '../services/exxeGuides.js';
import { isAccessDeniedError } from '../lib/shopify.js';

const mkFo = (id, name, profile, methodType = 'SHIPPING') => ({
    id: `gid://shopify/FulfillmentOrder/${id}`,
    status: 'OPEN',
    deliveryMethod: { methodType, presentedName: name, serviceCode: name },
    lineItems: { nodes: [{ lineItem: { variant: { deliveryProfile: profile } } }] },
});
const HERRAJES_PROFILE = { id: 'gid://shopify/DeliveryProfile/113109958886', name: 'Herrajes y Ferreteria' };
const MADERAS_PROFILE = { id: 'gid://shopify/DeliveryProfile/113473716454', name: 'Maderas' };
const FO_HERRAJES = mkFo(1, 'Costo de envío', HERRAJES_PROFILE);
const FO_MADERAS = mkFo(2, 'Costo de envio', MADERAS_PROFILE);
const FO_PICKUP = mkFo(3, 'Retiro', HERRAJES_PROFILE, 'PICK_UP');
const FO_NO_VARIANT = {
    id: 'gid://shopify/FulfillmentOrder/4',
    status: 'OPEN',
    deliveryMethod: { methodType: 'SHIPPING' },
    lineItems: { nodes: [{ lineItem: { variant: null } }] },
};

// Sin permiso read_shipping: el lineItem no trae variant/deliveryProfile
const FO_HERRAJES_SIN_PERFIL = { ...FO_HERRAJES, lineItems: { nodes: [{ lineItem: {} }] } };

const FIXTURE = {
    DeliveryNumber: '3185023373',
    ReferenceDocument: '030 - 177642',
    Code: 0,
    ShipFromID: '811028650',
    DeliveryDate: '0001-01-01T00:00:00',
    StatusDelivery: [
        { Status: 'ENTREGA EXXE', StatusDate: '2025-12-18T15:54:40.703', type: 'EVENTO', Description: '' },
        { Status: 'GUIA EN REPARTO', StatusDate: '2025-12-18T05:06:25.31', type: 'EVENTO' },
        { Status: 'CONSOLIDACION DE CARGA*-', StatusDate: '2025-12-17T23:50:34.573', type: 'NOVEDAD' },
        { Status: 'GUIA CREADA', StatusDate: '2025-12-16T15:26:06.97', type: 'EVENTO' },
        { Status: 'EN PREDESPACHO', StatusDate: '2025-12-16T15:23:09.58', type: 'EVENTO' },
    ],
};

export async function testExxe() {
    // normalizarEstado
    assert.equal(normalizarEstado('EN PREDESPACHO'), 'Enviado');
    assert.equal(normalizarEstado('GUIA CREADA'), 'Enviado');
    assert.equal(normalizarEstado('ENTREGA EXXE'), 'Entregado');
    assert.equal(normalizarEstado('GUIA EN REPARTO'), 'En camino');
    assert.equal(normalizarEstado('CONSOLIDACION DE CARGA*-'), 'En camino');
    assert.equal(normalizarEstado('DEVOLUCION'), 'Novedad');
    assert.equal(normalizarEstado(''), 'En camino');
    assert.equal(normalizarEstado(null), 'En camino');

    // parseExxeDate (hora Colombia UTC-5)
    assert.equal(parseExxeDate('2026-09-02T17:27:06.76'), '2026-09-02T22:27:06.760Z');
    assert.equal(parseExxeDate('0001-01-01T00:00:00'), null);
    assert.equal(parseExxeDate(null), null);
    assert.equal(parseExxeDate('basura'), null);

    // parseExxeTracking
    const t = parseExxeTracking(FIXTURE);
    assert.equal(t.estadoActual, 'Entregado');
    assert.equal(t.estadoOriginal, 'ENTREGA EXXE');
    assert.equal(t.fechaActualizacion, '2025-12-18T20:54:40.703Z');
    assert.equal(t.fechaEntrega, '2025-12-18T20:54:40.703Z');
    assert.equal(t.fechaEnvio, '2025-12-16T20:26:06.970Z');
    assert.equal(t.guia, '3185023373');
    assert.equal(t.factura, '030 - 177642');

    // Orden de eventos no importa (se ordena por fecha)
    const rev = parseExxeTracking({ ...FIXTURE, StatusDelivery: [...FIXTURE.StatusDelivery].reverse() });
    assert.equal(rev.estadoActual, 'Entregado');

    // No entregado: sin fechaEntrega
    const enCamino = parseExxeTracking({ ...FIXTURE, StatusDelivery: FIXTURE.StatusDelivery.slice(1) });
    assert.equal(enCamino.estadoActual, 'En camino');
    assert.equal(enCamino.fechaEntrega, null);

    // No encontrado
    assert.equal(
        parseExxeTracking({
            Code: -1,
            Message: 'No se encontraron registros con ese documento',
            ShipFromID: null,
            DeliveryNumber: 'x',
            StatusDelivery: null,
        }),
        null
    );
    assert.equal(parseExxeTracking(null), null);

    // buildExxeTrackingUrl
    assert.equal(buildExxeTrackingUrl('123'), 'https://solexapp.exxe.com.co/SolexRC/g?Numero=123');

    // parseExxeDeliveryProfiles
    assert.deepEqual(parseExxeDeliveryProfiles(undefined), DEFAULT_EXXE_DELIVERY_PROFILES);
    assert.deepEqual(parseExxeDeliveryProfiles('  , '), DEFAULT_EXXE_DELIVERY_PROFILES);
    assert.deepEqual(parseExxeDeliveryProfiles('Herrajes y Ferreteria, Maderas'), ['Herrajes y Ferreteria', 'Maderas']);

    // selectExxeFulfillmentOrders / isExxeFulfillmentOrder
    const def = DEFAULT_EXXE_DELIVERY_PROFILES;
    assert.deepEqual(selectExxeFulfillmentOrders([FO_HERRAJES, FO_MADERAS], def).map((f) => f.id), [FO_HERRAJES.id]);
    assert.deepEqual(selectExxeFulfillmentOrders([FO_MADERAS, FO_HERRAJES], def).map((f) => f.id), [FO_HERRAJES.id]);
    assert.equal(isExxeFulfillmentOrder(FO_HERRAJES, ['HERRAJES Y FERRETERÍA']), true);
    assert.equal(isExxeFulfillmentOrder(FO_HERRAJES, ['113109958886']), true);
    assert.equal(isExxeFulfillmentOrder(FO_HERRAJES, ['gid://shopify/DeliveryProfile/113109958886']), true);
    assert.equal(isExxeFulfillmentOrder(FO_MADERAS, ['113109958886']), false);
    assert.equal(isExxeFulfillmentOrder(FO_PICKUP, def), false);
    assert.equal(isExxeFulfillmentOrder(FO_NO_VARIANT, def), false);
    assert.deepEqual(selectExxeFulfillmentOrders([FO_HERRAJES, FO_MADERAS], ['Maderas']).map((f) => f.id), [FO_MADERAS.id]);
    assert.deepEqual(selectExxeFulfillmentOrders(null, def), []);

    // chooseExxeFulfillmentOrders
    const choose = (openFos, profilesAvailable) =>
        chooseExxeFulfillmentOrders({ openFos, profiles: def, profilesAvailable });
    const nada = { fos: [], status: 'no_open_fulfillment_orders' };
    for (const available of [true, false]) {
        assert.deepEqual(choose([], available), nada);
        assert.deepEqual(choose([FO_PICKUP], available), nada);
    }
    assert.deepEqual(choose([FO_HERRAJES, FO_MADERAS], true), { fos: [FO_HERRAJES], status: 'fulfill' });
    assert.deepEqual(choose([FO_MADERAS], true), { fos: [], status: 'no_exxe_profile' });
    assert.deepEqual(choose([FO_HERRAJES_SIN_PERFIL], false), { fos: [FO_HERRAJES_SIN_PERFIL], status: 'fulfill' });
    assert.deepEqual(choose([FO_HERRAJES, FO_MADERAS], false), { fos: [], status: 'profile_unavailable' });
    assert.deepEqual(choose([FO_PICKUP, FO_MADERAS], false), { fos: [FO_MADERAS], status: 'fulfill' });

    // isAccessDeniedError
    assert.equal(
        isAccessDeniedError(new Error('Shopify GraphQL errors: [{"message":"Access denied for deliveryProfile field.","extensions":{"code":"ACCESS_DENIED"}}]')),
        true
    );
    assert.equal(isAccessDeniedError(new Error('ACCESS_DENIED')), true);
    assert.equal(isAccessDeniedError(new Error('Shopify API error (429): throttled')), false);
    assert.equal(isAccessDeniedError(null), false);
    assert.equal(isAccessDeniedError(undefined), false);

    // runExxeGuidesSync: omitido, usa Fulfillment/Order (Mongoose) directamente y requiere DB.
    console.log('✔ Exxe OK');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    testExxe().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
