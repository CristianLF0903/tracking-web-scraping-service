import axios from 'axios';
import { normalizeShopifyId } from './carriers.js';
import { getAccessToken } from './shopifyAuth.js';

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

const OPEN_FULFILLMENT_ORDERS_QUERY = `
query OpenFulfillmentOrders($id: ID!) {
  order(id: $id) {
    fulfillmentOrders(first: 20) {
      nodes {
        id
        status
        deliveryMethod {
          methodType
          serviceCode
          presentedName
        }
        lineItems(first: 100) {
          nodes {
            id
            remainingQuantity
          }
        }
      }
    }
  }
}
`;

// Requiere el scope read_shipping; se consulta aparte para no romper el flujo base si falta
const OPEN_FULFILLMENT_ORDERS_WITH_PROFILE_QUERY = `
query OpenFulfillmentOrdersWithProfile($id: ID!) {
  order(id: $id) {
    fulfillmentOrders(first: 20) {
      nodes {
        id
        status
        deliveryMethod {
          methodType
          serviceCode
          presentedName
        }
        lineItems(first: 100) {
          nodes {
            id
            remainingQuantity
            lineItem {
              variant {
                deliveryProfile {
                  id
                  name
                }
              }
            }
          }
        }
      }
    }
  }
}
`;

const FULFILLMENT_ORDER_REPORT_PROGRESS_MUTATION = `
mutation FulfillmentOrderReportProgress($id: ID!, $progressReport: FulfillmentOrderReportProgressInput) {
  fulfillmentOrderReportProgress(id: $id, progressReport: $progressReport) {
    fulfillmentOrder {
      id
      status
    }
    userErrors {
      field
      message
      code
    }
  }
}
`;

const ORDER_DELIVERY_METHOD_QUERY = `
query OrderDeliveryMethod($id: ID!) {
  order(id: $id) {
    fulfillmentOrders(first: 20) {
      nodes {
        deliveryMethod {
          methodType
        }
      }
    }
  }
}
`;

const FULFILLMENT_CREATE_MUTATION = `
mutation FulfillmentCreate($fulfillment: FulfillmentInput!) {
  fulfillmentCreate(fulfillment: $fulfillment) {
    fulfillment {
      id
      status
    }
    userErrors {
      field
      message
    }
  }
}
`;

const FULFILLMENT_TRACKING_UPDATE_MUTATION = `
mutation FulfillmentTrackingInfoUpdate($fulfillmentId: ID!, $trackingInfoInput: FulfillmentTrackingInput!, $notifyCustomer: Boolean) {
  fulfillmentTrackingInfoUpdate(fulfillmentId: $fulfillmentId, trackingInfoInput: $trackingInfoInput, notifyCustomer: $notifyCustomer) {
    fulfillment {
      id
    }
    userErrors {
      field
      message
    }
  }
}
`;

// fulfillmentOrderReportProgress existe solo desde la versión 2026-04; también se usa
// para leer deliveryProfile en las consultas de FulfillmentOrders.
export function getFulfillmentApiVersion() {
    return process.env.SHOPIFY_FULFILLMENT_API_VERSION || '2026-10';
}

async function getShopifyConfig({ apiVersion: apiVersionOverride } = {}) {
    const store = process.env.SHOPIFY_STORE;
    const apiVersion = apiVersionOverride || process.env.SHOPIFY_API_VERSION || '2025-01';

    if (!store) {
        throw new Error('Falta la variable de entorno SHOPIFY_STORE.');
    }

    const token = await getAccessToken();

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
    let tokenRefreshed = false;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            const response = await axios(config);
            return response.data;
        } catch (error) {
            const status = error.response?.status;
            // 401: el token pudo expirar/revocarse; se refresca una vez y se reintenta (no aplica al token legacy)
            if (status === 401 && !tokenRefreshed && !process.env.SHOPIFY_ADMIN_ACCESS_TOKEN) {
                tokenRefreshed = true;
                const newToken = await getAccessToken({ forceRefresh: true });
                config = { ...config, headers: { ...config.headers, 'X-Shopify-Access-Token': newToken } };
                attempt--;
                continue;
            }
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

    const { baseUrl, headers } = await getShopifyConfig();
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

    const { baseUrl, headers } = await getShopifyConfig();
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
export async function shopifyGraphql(query, variables = {}, { apiVersion } = {}) {
    const { baseUrl, headers } = await getShopifyConfig({ apiVersion });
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

/**
 * Mapea el estado interno de la guía al status de FulfillmentEvent de Shopify.
 * DELAYED es el evento más general para novedades; el detalle del transportista queda en MongoDB.
 */
export function mapStatusToShopifyEvent(status) {
    switch (status) {
        case 'En camino':
            return 'IN_TRANSIT';
        case 'Entregado':
            return 'DELIVERED';
        case 'Novedad':
            return 'DELAYED';
        default:
            return null;
    }
}

/**
 * Obtiene los FulfillmentOrders abiertos (OPEN / IN_PROGRESS) de una orden.
 */
export async function getOpenFulfillmentOrders(orderId) {
    return fetchOpenFulfillmentOrders(OPEN_FULFILLMENT_ORDERS_QUERY, orderId);
}

async function fetchOpenFulfillmentOrders(query, orderId) {
    const cleanId = normalizeShopifyId(orderId);
    const data = await shopifyGraphql(
        query,
        { id: `gid://shopify/Order/${cleanId}` },
        { apiVersion: getFulfillmentApiVersion() }
    );

    const nodes = Array.isArray(data?.order?.fulfillmentOrders?.nodes)
        ? data.order.fulfillmentOrders.nodes
        : [];
    return nodes.filter((n) => n?.status === 'OPEN' || n?.status === 'IN_PROGRESS');
}

/**
 * Igual que getOpenFulfillmentOrders pero incluye el perfil de envío de cada línea (requiere read_shipping).
 */
export async function getOpenFulfillmentOrdersWithProfiles(orderId) {
    return fetchOpenFulfillmentOrders(OPEN_FULFILLMENT_ORDERS_WITH_PROFILE_QUERY, orderId);
}

export function isAccessDeniedError(error) {
    const msg = String(error?.message || '');
    return msg.includes('ACCESS_DENIED') || msg.includes('Access denied');
}

/**
 * Marca un FulfillmentOrder como "En curso" (IN_PROGRESS) en Shopify.
 */
export async function reportFulfillmentOrderProgress(fulfillmentOrderId, { reasonNotes } = {}) {
    const progressReport = reasonNotes ? { reasonNotes: String(reasonNotes).slice(0, 256) } : undefined;
    const data = await shopifyGraphql(
        FULFILLMENT_ORDER_REPORT_PROGRESS_MUTATION,
        { id: fulfillmentOrderId, progressReport },
        { apiVersion: getFulfillmentApiVersion() }
    );

    const result = data?.fulfillmentOrderReportProgress;
    const userErrors = result?.userErrors || [];
    if (userErrors.length > 0) {
        throw new Error(userErrors.map((e) => e.message).join('; '));
    }
    return result?.fulfillmentOrder || null;
}

/**
 * Devuelve 'pickup' solo si hay al menos un fulfillment order y TODOS son PICK_UP;
 * en órdenes mixtas (algún envío) o sin fulfillment orders devuelve 'shipping'.
 */
export async function getOrderDeliveryMethod(orderId) {
    const cleanId = normalizeShopifyId(orderId);
    const data = await shopifyGraphql(ORDER_DELIVERY_METHOD_QUERY, {
        id: `gid://shopify/Order/${cleanId}`,
    });

    const nodes = Array.isArray(data?.order?.fulfillmentOrders?.nodes)
        ? data.order.fulfillmentOrders.nodes
        : [];
    return nodes.length > 0 && nodes.every((n) => n?.deliveryMethod?.methodType === 'PICK_UP')
        ? 'pickup'
        : 'shipping';
}

/**
 * Crea un Fulfillment en Shopify con la información de tracking. Retorna el id numérico.
 */
export async function createShopifyFulfillment({
    fulfillmentOrderIds,
    trackingInfo: { company, number, url } = {},
    notifyCustomer = true,
}) {
    const data = await shopifyGraphql(FULFILLMENT_CREATE_MUTATION, {
        fulfillment: {
            lineItemsByFulfillmentOrder: fulfillmentOrderIds.map((id) => ({ fulfillmentOrderId: id })),
            notifyCustomer,
            trackingInfo: { company, number, url },
        },
    });

    const result = data?.fulfillmentCreate;
    if (Array.isArray(result?.userErrors) && result.userErrors.length > 0) {
        throw new Error(`Shopify userErrors: ${result.userErrors.map((e) => e.message).join('; ')}`);
    }
    return normalizeShopifyId(result?.fulfillment?.id);
}

/**
 * Actualiza el tracking de un Fulfillment existente. Retorna el id numérico.
 */
export async function updateShopifyFulfillmentTracking(
    shopifyFulfillmentId,
    { company, number, url },
    notifyCustomer = true
) {
    const cleanId = normalizeShopifyId(shopifyFulfillmentId);
    const data = await shopifyGraphql(FULFILLMENT_TRACKING_UPDATE_MUTATION, {
        fulfillmentId: `gid://shopify/Fulfillment/${cleanId}`,
        trackingInfoInput: { company, number, url },
        notifyCustomer,
    });

    const result = data?.fulfillmentTrackingInfoUpdate;
    if (Array.isArray(result?.userErrors) && result.userErrors.length > 0) {
        throw new Error(`Shopify userErrors: ${result.userErrors.map((e) => e.message).join('; ')}`);
    }
    return normalizeShopifyId(result?.fulfillment?.id);
}
