import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { selectProgressFulfillmentOrders } from '../services/invoiceProgress.js';

export async function testInvoiceProgress() {
    const fos = [
        { id: 'gid://shopify/FulfillmentOrder/1', status: 'OPEN', deliveryMethod: { methodType: 'SHIPPING' } },
        { id: 'gid://shopify/FulfillmentOrder/2', status: 'OPEN', deliveryMethod: { methodType: 'PICK_UP' } },
        { id: 'gid://shopify/FulfillmentOrder/3', status: 'IN_PROGRESS' },
        { id: 'gid://shopify/FulfillmentOrder/4', status: 'CLOSED' },
        { id: 'gid://shopify/FulfillmentOrder/5', status: 'OPEN', deliveryMethod: { methodType: 'NONE' } },
        { id: 'gid://shopify/FulfillmentOrder/6', status: 'OPEN', deliveryMethod: { methodType: 'LOCAL' } },
        { id: 'gid://shopify/FulfillmentOrder/7', status: 'OPEN' },
        { id: 'gid://shopify/FulfillmentOrder/8', status: 'OPEN', deliveryMethod: null },
        { id: 'gid://shopify/FulfillmentOrder/9', status: 'OPEN', deliveryMethod: { methodType: 'pick_up' } },
    ];
    assert.deepEqual(
        selectProgressFulfillmentOrders(fos).map((f) => f.id),
        [1, 6, 7, 8].map((n) => `gid://shopify/FulfillmentOrder/${n}`)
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
