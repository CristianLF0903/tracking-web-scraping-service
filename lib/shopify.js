import axios from 'axios';
import { normalizeShopifyId } from './carriers.js';

const PRODUCTS_MEDIA_AND_BARCODE_QUERY = `
query ProductsFirstImage($productIds: [ID!]!) {
  nodes(ids: $productIds) {
    id
    ... on Product {
      featuredImage {
        id
        url
        altText
      }
    }
    ... on ProductVariant {
      barcode
    }
  }
}
`;

const FULFILLMENT_EVENT_CREATE_MUTATION = `
mutation FulfillmentEventCreate($fulfillmentEvent: FulfillmentEventInput!) {
  fulfillmentEventCreate(fulfillmentEvent: $fulfillmentEvent) {
    fulfillmentEvent {
      id
      status
      happenedAt
    }
    userErrors {
      field
      message
    }
  }
}
`;

function getShopifyConfig() {
    const store = process.env.SHOPIFY_STORE;
    const token = process.env.SHOPIFY_ADMIN_ACCESS_TOKEN;
    const apiVersion = process.env.SHOPIFY_API_VERSION || '2025-01';

    if (!store || !token) {
        throw new Error(
            'Faltan variables de entorno SHOPIFY_STORE o SHOPIFY_ADMIN_ACCESS_TOKEN.'
        );
    }

    return {
        baseUrl: `https://${store}/admin/api/${apiVersion}`,
        headers: {
            'X-Shopify-Access-Token': token,
            'Content-Type': 'application/json',
        },
    };
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function shopifyRequest(config, retries = 3) {
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const response = await axios(config);
            return response.data;
        } catch (error) {
            const status = error.response?.status;
            if ((status === 429 || status >= 500) && attempt < retries) {
                const retryAfterSec = Number(error.response?.headers?.['retry-after']) || 1;
                await sleep(Math.max(retryAfterSec * 1000, 600 * (attempt + 1)));
                continue;
            }
            const detail = error.response?.data ? JSON.stringify(error.response.data) : error.message;
            throw new Error(`Shopify API error (${status || 'network'}): ${detail}`);
        }
    }
}

/**
 * Consulta una orden completa en Shopify Admin REST API.
 */
export async function getOrderById(orderId) {
    const cleanId = normalizeShopifyId(orderId);
    if (!cleanId) {
        throw new Error('orderId inválido.');
    }

    const { baseUrl, headers } = getShopifyConfig();
    const data = await shopifyRequest({
        method: 'GET',
        url: `${baseUrl}/orders/${cleanId}.json`,
        headers,
        timeout: 15000,
    });

    return data?.order || null;
}

/**
 * Consulta los metafields de la orden y extrae el metafield con key === "factura".
 */
export async function getOrderInvoiceMetafield(orderId) {
    const cleanId = normalizeShopifyId(orderId);
    if (!cleanId) {
        throw new Error('orderId inválido.');
    }

    const { baseUrl, headers } = getShopifyConfig();
    const data = await shopifyRequest({
        method: 'GET',
        url: `${baseUrl}/orders/${cleanId}/metafields.json`,
        headers,
        timeout: 15000,
    });

    const metafields = Array.isArray(data?.metafields) ? data.metafields : [];
    const facturaMetafield = metafields.find((m) => m?.key === 'factura');
    const value = facturaMetafield?.value != null ? String(facturaMetafield.value).trim() : '';

    return value || 'Sin facturar';
}

/**
 * Ejecuta una consulta/mutación GraphQL en Shopify Admin API.
 */
export async function shopifyGraphql(query, variables = {}) {
    const { baseUrl, headers } = getShopifyConfig();
    const payload = await shopifyRequest({
        method: 'POST',
        url: `${baseUrl}/graphql.json`,
        headers,
        data: { query, variables },
        timeout: 15000,
    });

    if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
        throw new Error(`Shopify GraphQL errors: ${JSON.stringify(payload.errors)}`);
    }

    return payload?.data || {};
}

/**
 * Replica la lógica de `Code in JavaScript` -> `Preparar GIDs` -> `Get producto img Shopify`
 * -> `Unir informacion` para enriquecer los line_items con `urlImg` (Product) y `barcode` (ProductVariant).
 */
export async function enrichOrderProducts(lineItems = []) {
    if (!Array.isArray(lineItems) || lineItems.length === 0) {
        return [];
    }

    const baseProducts = lineItems.map((item) => {
        const productId = item?.product_id != null ? String(item.product_id) : '';
        const variantId = item?.variant_id != null ? String(item.variant_id) : '';
        return {
            productId,
            variantId,
            name: item?.name || '',
            sku: item?.sku || '',
            quantity: Number(item?.quantity || item?.current_quantity || 0),
            vendor: item?.vendor || '',
            gid: productId ? `gid://shopify/Product/${productId}` : null,
            variantGid: variantId ? `gid://shopify/ProductVariant/${variantId}` : null,
        };
    });

    const gidSet = new Set();
    for (const p of baseProducts) {
        if (p.gid) gidSet.add(p.gid);
        if (p.variantGid) gidSet.add(p.variantGid);
    }

    const nodeByGid = new Map();
    const allGids = [...gidSet];

    if (allGids.length > 0) {
        // Shopify GraphQL nodes(ids:) admite máximo 250 GIDs por consulta
        const chunkSize = 250;
        for (let i = 0; i < allGids.length; i += chunkSize) {
            const chunk = allGids.slice(i, i + chunkSize);
            try {
                const data = await shopifyGraphql(PRODUCTS_MEDIA_AND_BARCODE_QUERY, {
                    productIds: chunk,
                });
                const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
                for (const node of nodes) {
                    if (node?.id) {
                        nodeByGid.set(node.id, node);
                    }
                }
            } catch (error) {
                // Mantiene resiliencia igual que el workflow original: si falla imagen/barcode, continúa sin bloquear la orden
                console.warn(
                    `No se pudieron enriquecer imágenes/barcodes en Shopify (${chunk.length} GIDs en el chunk):`,
                    error.message
                );
            }
        }
    }

    return baseProducts.map((p) => {
        const productNode = p.gid ? nodeByGid.get(p.gid) : null;
        const variantNode = p.variantGid ? nodeByGid.get(p.variantGid) : null;

        return {
            productId: p.productId,
            variantId: p.variantId,
            name: p.name,
            quantity: p.quantity,
            sku: p.sku,
            barcode: variantNode?.barcode || '',
            vendor: p.vendor,
            urlImg: productNode?.featuredImage?.url || '',
        };
    });
}

/**
 * Crea un FulfillmentEvent en Shopify (ej. IN_TRANSIT, DELIVERED).
 */
export async function createFulfillmentEvent(shopifyFulfillmentId, status, happenedAtIso) {
    const cleanId = normalizeShopifyId(shopifyFulfillmentId);
    const data = await shopifyGraphql(FULFILLMENT_EVENT_CREATE_MUTATION, {
        fulfillmentEvent: {
            fulfillmentId: `gid://shopify/Fulfillment/${cleanId}`,
            status,
            happenedAt: happenedAtIso || new Date().toISOString(),
        },
    });

    const result = data?.fulfillmentEventCreate;
    if (Array.isArray(result?.userErrors) && result.userErrors.length > 0) {
        throw new Error(`Shopify userErrors: ${JSON.stringify(result.userErrors)}`);
    }
    return result?.fulfillmentEvent || null;
}
