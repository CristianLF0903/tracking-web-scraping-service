import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { selectProgressFulfillmentOrders } from '../services/invoiceProgress.js';

export async function testInvoiceProgress() {
    const fos = [
        { id: 'gid://shopify/FulfillmentOrder/1', status: 'OPEN', deliveryMethod: { methodType: 'SHIPPING' } },
        { id: 'gid://shopify/FulfillmentOrder/2', status: 'OPEN', deliveryMethod: { methodType: 'PICK_UP' } },
        { id: 'gid://shopify/FulfillmentOrder/3', status: 'IN_PROGRESS' },
        { id: 'gid://shopify/FulfillmentOrder/4', status: 'CLOSED' },
    ];
    assert.deepEqual(
        selectProgressFulfillmentOrders(fos).map((f) => f.id),
        ['gid://shopify/FulfillmentOrder/1', 'gid://shopify/FulfillmentOrder/2']
    );
    assert.deepEqual(selectProgressFulfillmentOrders([fos[2], fos[3]]), []);
    assert.deepEqual(selectProgressFulfillmentOrders(null), []);
    assert.deepEqual(selectProgressFulfillmentOrders(undefined), []);
    assert.deepEqual(selectProgressFulfillmentOrders([null, fos[0]]).map((f) => f.id), [fos[0].id]);

    // runInvoiceProgressSync: omitido, usa Mongoose y requiere DB.
    console.log('✔ Invoice progress OK');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    testInvoiceProgress().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
