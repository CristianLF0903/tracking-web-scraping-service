# 📦 Tracking Madecentro API

API en **Express 5** (Node.js, ES Modules) desplegada en **Vercel**. Hace cuatro cosas:

- Consulta guías en transportadoras colombianas (APIs y scraping).
- Sincroniza pedidos y envíos de Shopify en **MongoDB Atlas**, con historial de eventos.
- Envía notificaciones de WhatsApp (Cloud API) y responde automáticamente a los mensajes entrantes.
- Ofrece un panel de KPIs embebido en el admin de Shopify.

Los crons los dispara **Shopify Flow**, porque el plan Hobby de Vercel no permite crons por hora.

---

## 🛠️ Stack

- Node.js ESM, Express 5, Mongoose 9 (MongoDB Atlas)
- Axios y Cheerio; Puppeteer (Stealth) y Playwright Firefox; Camoufox (opcional)
- Shopify Admin API (OAuth con tokens expiring), App Bridge y Polaris web components
- WhatsApp Cloud API
- pnpm, Vercel (Fluid Compute)

---

## 📁 Estructura

```
├── index.js / app.js          # Arranque y configuración de Express
├── config/constants.js        # URLs y constantes de scrapers
├── middlewares/
│   ├── auth.js                # JWT, x-api-key (Flow), CRON_SECRET
│   └── shopifySession.js      # Session token de App Bridge (panel)
├── routes/                    # auth, tracking, orders, fulfillments, cron,
│                              # shopifyAuth, whatsappWebhook, dashboard
├── services/
│   ├── <transportadora>.js    # Un scraper o cliente API por transportadora
│   ├── exxe.js                # Cliente API de Exxe Logística (Solex)
│   ├── exxeGuides.js          # Cron que crea el fulfillment con la guía de Exxe
│   ├── interrapidisimo.js     # Scraper de Inter Rapidísimo (Puppeteer, grupo browser)
│   ├── trackingDispatcher.js  # Elige el scraper según la transportadora
│   ├── trackingSync.js        # Cron de rastreo
│   ├── orderSync.js           # Ingesta y sincronización de pedidos y envíos
│   ├── notifications.js       # Cola (outbox) de WhatsApp
│   ├── whatsappAutoReply.js   # Respuesta automática del webhook
│   └── dashboard.js           # KPIs, exportación CSV, historial
├── lib/                       # mongodb, shopify, shopifyAuth, whatsapp, carriers, events
├── models/                    # Order, Fulfillment, Event, Notification, Carrier,
│                              # WhatsappTemplate, ShopifySession, InboundMessage
├── views/dashboardPage.js     # HTML del panel embebido
├── scripts/                   # Migraciones históricas, seeds y sync-carrier-scrapers.js
├── utils/                     # browser, htmlParser, fileUtils
├── tests/                     # Pruebas por módulo
├── shopify.app.toml           # Configuración de la app (Shopify CLI)
└── vercel.json
```

---

## ⚙️ Instalación local

```bash
pnpm install
npx playwright install firefox
cp .env.example .env   # completar los valores
pnpm dev               # o: pnpm debug (navegadores visibles)
```

---

## 🔐 Autenticación

| Mecanismo | Header | Dónde se usa |
|---|---|---|
| JWT | `Authorization: Bearer <jwt>` | `/api/tracking`, `/api/orders`, `/api/fulfillments` |
| API key | `x-api-key: <API_KEY_SHOPIFY_FLOW>` | `/api/orders`, `/api/fulfillments` (Shopify Flow) |
| Cron secret | `Authorization: Bearer <CRON_SECRET>` | `/api/cron/*` |
| Session token de App Bridge | `Authorization: Bearer <id_token>` | `/api/dashboard/*` |
| Firma de Meta | `X-Hub-Signature-256` | `POST /api/whatsapp/webhook` |

Para obtener un JWT, envía `POST /api/auth/token` con body `{ "clientId", "clientSecret" }`. La respuesta trae `token` con la duración de `JWT_EXPIRES_IN`. Si falta `JWT_SECRET`, `API_CLIENT_ID` o `API_CLIENT_SECRET`, la API responde 500; no hay valores por defecto. `REQUIRE_AUTH=false` desactiva el JWT y la API key, solo en local.

Los previews de Vercel están protegidos: agrega el header o el parámetro `x-vercel-protection-bypass`.

---

## 📡 Endpoints

### Tracking (JWT)

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/tracking/:guia/:transportadora` | Consulta una guía |
| POST | `/api/tracking/batch` | Consulta varias guías. Body: `{ items: [{ guia, transportadora }], concurrency: 1-10 (3) }` |

### Pedidos y envíos (JWT o x-api-key)

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/api/orders/receive` | Ingesta desde Flow. Body: `{ orderId }` (número o GID). Sincroniza el pedido, los envíos y la cancelación, y notifica el pago |
| GET | `/api/orders` | Lista paginada (`page`, `limit` ≤ 200). Filtros: `status`, `invoiceStatus`, `channel`, `orderNumber`, `document`, `from`, `to`, `deliveryMethod` |
| GET | `/api/orders/:orderId` | Detalle de un pedido |
| GET | `/api/orders/:orderId/fulfillments` | Envíos del pedido |
| GET | `/api/orders/:orderId/events` | Historial del pedido (`type`, `order=asc\|desc`) |
| POST | `/api/orders/:orderId/sync` | Resincroniza el pedido desde Shopify |
| GET | `/api/fulfillments` | Lista paginada (`limit` ≤ 500). Filtros: `status`, `trackingNumber` |
| PATCH | `/api/fulfillments/:id/status` | Cambia el estado. Body: `status`, `lastCarrierUpdateAt`, `estadoOriginal`, `source`, `metadata`. Lo envía a Shopify y encola el WhatsApp. `source` ausente se guarda como `scraper`; un valor fuera de `EVENT_SOURCES` (incluye `cron_exxe_guides`) se guarda como `manual` |

### Crons (Bearer CRON_SECRET, disparados por Shopify Flow)

| Ruta | Qué hace |
|---|---|
| `GET /api/cron/complete-orders?limit=` | Completa pedidos sin envío (40 por defecto, máx. 200) |
| `GET /api/cron/sync-invoices?limit=` | Revisa la factura en un metafield (50 por defecto, máx. 200). Al terminar envía los WhatsApp en cola |
| `GET /api/cron/tracking-sync?group=http\|browser&limit=` | Rastrea las guías que no están entregadas. `browser` procesa hasta `TRACKING_BROWSER_MAX` guías (3). Devuelve `byCarrier` (ver abajo) |
| `GET /api/cron/exxe-guides?limit=` | Crea el fulfillment con guía de los pedidos Exxe Logística (40 por defecto, máx. 200). Al terminar envía los WhatsApp en cola |
| `GET /api/cron/notifications?limit=` | Envía los WhatsApp pendientes |

Cada corrida respeta `CRON_TIME_BUDGET_MS` (25000), que debe ser menor que el timeout de la acción HTTP de Flow.

#### `tracking-sync`

La respuesta incluye `byCarrier`, con el conteo por transportadora:

```json
{
  "byCarrier": {
    "tcc": { "updated": 2, "unchanged": 1, "noData": 0, "error": 0, "timeout": 0, "skipped": 0 }
  }
}
```

En cada consulta se guardan en el `Fulfillment` `lastCarrierError` (`''`, `no_data`, `timeout` o el mensaje del error) y `lastCarrierErrorAt`. Un resultado válido los limpia; un scraper que devuelve `null` se registra como `no_data`.

#### `exxe-guides`

Flow lo dispara cada hora (Scheduled time + Send HTTP request, con `Authorization: Bearer <CRON_SECRET>`).

1. Selecciona pedidos con el tag `exxe-logistica`, facturados (`invoiceNumber` distinto de `Sin facturar`), no cancelados, con envío y con un fulfillment `Preparando` sin número de guía. Rota por `Order.exxeGuideCheckedAt`, así que cada corrida revisa primero los pedidos consultados hace más tiempo.
2. Consulta Exxe por el número de factura (formato `030 - 177642`).
3. Si ya existe la guía, crea el fulfillment en Shopify con el tracking: la empresa sale del diccionario `carriers` y la URL es `https://solexapp.exxe.com.co/SolexRC/g?Numero=<guía>`.
4. Sincroniza el pedido en MongoDB: el fulfillment pasa a `Enviado` y se encola la notificación `shipped`.

Respuesta:

```json
{
  "success": true,
  "totalPending": 12,
  "processed": 12,
  "stoppedByBudget": false,
  "fulfilled": 3,
  "notFound": 9,
  "errors": 0,
  "results": [],
  "notifications": {}
}
```

`stoppedByBudget: true` indica que se agotó `CRON_TIME_BUDGET_MS` antes de revisar todos los pedidos; los restantes se retoman en la siguiente corrida. `EXXE_NOTIFY_CUSTOMER=false` evita el correo de Shopify al crear el fulfillment.

### Shopify

| Ruta | Descripción |
|---|---|
| `GET /api/shopify/install` | Inicia OAuth. Si la app ya está instalada y la petición viene firmada por el admin, redirige a `/app`. `?force=1` obliga a repetir OAuth |
| `GET /api/shopify/callback` | Valida HMAC y state, guarda los tokens y vuelve al admin |
| `GET /app` | Panel embebido (HTML) |
| `GET /api/dashboard/metrics` | KPIs. Parámetros: `days` (30) o `from`/`to` (`YYYY-MM-DD`, hora Colombia), `stuckDays` (5), `slaDays` |
| `GET /api/dashboard/export/:dataset` | CSV (hasta 10.000 filas). `dataset`: `shipments`, `novelty`, `stuck` o `billing`. Acepta `from`/`to`/`days`/`stuckDays` (rango máximo 366 días). Solo `billing` usa `channel` (`all`, `pedidos_online`, `omnicanalidad`) e `invoice` (`all`, `invoiced`, `not_invoiced`); ambos valen `all` por defecto y un valor inválido responde 400 |
| `GET /api/dashboard/shipments?q=` | Busca por número de guía (prefijo) o de pedido |
| `GET /api/dashboard/shipments/:id/events` | Historial de la guía y del pedido |

### WhatsApp

| Ruta | Descripción |
|---|---|
| `GET /api/whatsapp/webhook` | Verificación de Meta (`hub.verify_token`) |
| `POST /api/whatsapp/webhook` | Mensajes entrantes. Responde con la plantilla informativa |

### Otros

`GET /health` (sin autenticación).

---

## 🚚 Transportadoras

| Transportadora | Método | Clave |
|---|---|---|
| Servientrega | API REST | `servientrega` |
| Aldía Logística (deshabilitada) | Scraping (axios) | `aldia` |
| Exxe Logística | API REST (axios) | `exxe` (alias legado `solexapp`) |
| Coordinadora | Scraping (puppeteer) | `coordinadora` |
| Envia.co | Scraping (puppeteer) | `envia` |
| Inter Rapidísimo | Scraping (puppeteer) | `interrapidisimo` |
| Rápido Ochoa | Scraping (puppeteer) | `rapidoochoa` |
| TCC | Scraping (puppeteer, vía 17track) | `tcc` |
| Veloenvios | Scraping (puppeteer) | `veloenvios` |
| Transprensa | Scraping (Camoufox) | `transprensa` |
| Haceb | Scraping (puppeteer) | `haceb` |
| Mabe | Scraping (puppeteer) | `mabe` |

Todas devuelven el mismo formato. `fechaActualizacion` se normaliza a `lastCarrierUpdateAt` (columna "Últ. movimiento" del panel) con `parseCarrierDate` (`utils/carrierDate.js`):

- `dd/mm/yyyy` (separadores `/`, `-` o `.`), con hora opcional `HH:mm[:ss]` y am/pm. Siempre día/mes, nunca mm/dd, en hora Colombia (`-05:00`).
- ISO sin zona y `yyyy/mm/dd hh:mm AM/PM` (Coordinadora) también se leen como `-05:00`. Con zona explícita se respeta.
- Otros formatos usan `new Date`. Si no se reconoce, queda `null` y se registra `[carrierDate] Fecha no reconocida`.

Antes, `new Date('15/12/2026')` daba Invalid Date y `07/12/2026` se leía como 12-jul. Los valores ya guardados con día/mes invertidos se corrigen con `pnpm repair:dates` (ver Migración y seeds).

Los estados se normalizan a `Preparando`, `Enviado`, `En camino`, `Novedad` o `Entregado`, y se conserva `estadoOriginal`.

El nombre de la transportadora se normaliza al guardarlo: si coincide con el nombre o la clave de la colección `carriers` (sin tildes ni mayúsculas) se usa el nombre del diccionario; si no, se pasa a Title Case. Para corregir guías ya guardadas usa `pnpm normalize:carriers`: por defecto solo lista los cambios (dry-run) y con `--apply` los escribe.

La colección `carriers` traduce el `trackingCompany` de Shopify a la clave del scraper y al grupo `http` o `browser`. La clave es el dominio sin TLD, en minúsculas. Se siembra con `pnpm seed:carriers`, que no sobrescribe ediciones manuales, y se cachea según `CARRIERS_CACHE_TTL_MS` (300000).

Solex usa la API de Exxe Logística (Solexapi), no scraping: `services/exxe.js` hace `POST /Login` con `EXXE_USERNAME` y `EXXE_PASSWORD`, guarda el bearer token hasta el `exp` del JWT y reintenta el login si recibe 401. El rastreo es `GET /shipment/getTracking/{guía o factura}`. Pertenece al grupo `http`.

Inter Rapidísimo (`services/interrapidisimo.js`, grupo `browser`) abre `https://siguetuenvio.interrapidisimo.com/` con Puppeteer (`getSharedBrowser`) y escribe la guía; la propia página resuelve el reto anti-bot ALTCHA. El scraper lee la respuesta JSON de `gateway.interrapidisimo.com` `ResultadoConsulta/ConsultarGuias` (`estadoGuia`, `fechaCreacion`) y, como respaldo para las fechas de las etapas, la línea de tiempo del DOM. El estado se mapea por el texto de `estadoGuia`:

| `estadoGuia` | Estado |
|---|---|
| Recibimos tu envío | `Enviado` |
| bodega, viajando, reparto, recoge en oficina | `En camino` |
| Entregamos tu envío | `Entregado` |
| devolución, novedad, no pudimos, intento | `Novedad` |

En Vercel se omite (`unsupported_on_vercel`) porque el ALTCHA de Inter rechaza las IP de Vercel; desde Colombia funciona. La API corporativa de Inter Rapidísimo está pendiente.

TCC (`services/tcc.js`, grupo `browser`) se consulta vía 17track: abre la página con navegador headless (`domcontentloaded`, plazo interno de 14 s, ~3 s típico) y lee la respuesta JSON de `POST https://t.17track.net/track/restapi` que dispara la propia página, que genera el `sign`. El estado se mapea por el enum `latest_status.status` de 17track, más reglas de texto sobre la descripción del último evento:

| `latest_status.status` | Estado |
|---|---|
| `InfoReceived` | `Enviado` |
| `InTransit`, `OutForDelivery`, `AvailableForPickup` | `En camino` |
| `Delivered` | `Entregado` |
| `DeliveryFailure`, `Exception` | `Novedad` |
| `NotFound` | sin mapeo (`null`) |
| `Expired` o status desconocido | solo reglas de texto; si no aplican, sin mapeo |

Las reglas de texto prevalecen sobre `InfoReceived`, `InTransit`, `OutForDelivery` y `AvailableForPickup`, y solo pueden dar `Novedad` o `Enviado`:

- `Novedad`: no entregad, novedad, devoluc, devuelt, incidenci, retenid, cancelad, fallid, siniestr.
- `Enviado`: no despachad, pendiente de despacho, programad, recogid (p. ej. "Mercancía no despachada por el remitente").

`Entregado` solo se obtiene con `Delivered`; el texto nunca lo produce. Una guía recién creada puede salir `NotFound` en 17track; si la respuesta es final (state `Success`) con `NotFound`, el scraper termina de inmediato sin esperar el plazo de 14 s.

Aldía está deshabilitada temporalmente (captcha Cloudflare Turnstile en su API de rastreo), pendiente API oficial. `DISABLED_CARRIERS` en `services/trackingDispatcher.js`: no se consulta en ningún entorno, `carrierGroup` devuelve `null` y las guías quedan con `trackingGroup` `none`.

Camoufox no está disponible en Vercel; ahí se usa Playwright Firefox como respaldo.

---

## 🗄️ Colecciones (MongoDB)

| Colección | Contenido |
|---|---|
| `orders` | Pedido: cliente, direcciones, productos, factura, canal (`pedidos_online` u `omnicanalidad`), método de entrega, nota (`note`) |
| `fulfillments` | Envío: guía, transportadora, estado, fechas, contador de novedades |
| `events` | Historial de cambios (`STATUS_CHANGED`, `INVOICE_UPDATED`, `NOTIFICATION_SENT`…) |
| `notifications` | Cola de WhatsApp, idempotente por `dedupeKey` |
| `whatsapp_templates` | Plantilla por disparador (`key`, `name`, `language`, `params`, `enabled`) |
| `whatsapp_inbound` | Mensajes entrantes y respuesta enviada (se borran a los 30 días) |
| `shopify_sessions` | Tokens OAuth de Shopify |
| `carriers` | Diccionario de transportadoras |

---

## 🛍️ App de Shopify

La app es una custom app de Partners instalada en una tienda de otra organización. Por eso no existe un token `shpat_` estático y se usa OAuth con tokens offline expiring: el access token dura 1 h y el refresh token dura 90 días y rota en cada refresco.

1. Define `SHOPIFY_STORE`, `SHOPIFY_CLIENT_ID` y `SHOPIFY_CLIENT_SECRET`. `SHOPIFY_APP_URL` es opcional.
2. Corre `shopify app deploy` para publicar `shopify.app.toml` (`application_url = /app`, `embedded = true`, `redirect_urls`). Repite este paso cada vez que cambie el toml.
3. Abre la app desde el admin. La primera vez, o con `/api/shopify/install?force=1`, se ejecuta OAuth. Los tokens se guardan en `shopify_sessions` y se refrescan solos.
4. Si el refresh token caduca o Shopify responde 401, vuelve a instalar.

`SHOPIFY_ADMIN_ACCESS_TOKEN` es un override legacy: si está definido, se usa ese token y se omite OAuth.

Las custom apps de Partners instaladas fuera de la organización necesitan un IP allowlist en Shopify. Para Vercel usa los ASN 14618 y 16509, limitados a United States.

### Panel embebido

El panel muestra:

- Resumen: pedidos, ventas, ticket promedio, % facturado, entregas, SLA, novedades abiertas, envíos atascados.
- Facturación: facturados contra sin facturar, por canal y por día.
- Guías por estado: las creadas en el periodo y el estado actual.
- Transportadoras: envíos, días de entrega (promedio, mínimo, máximo), % dentro del SLA, % con novedad.
- Novedades: abiertas, motivos, tiempo de resolución.
- Envíos atascados: guías sin movimiento hace más de `stuckDays` días.
- Tiempos internos: de pago a factura y de factura a despacho.
- WhatsApp y destinos principales por ciudad.

Se exportan a CSV (separador `;`, UTF-8 con BOM) las tablas de envíos, novedades y atascados, y los pedidos de facturación desde el botón **Exportar pedidos (CSV)** (rango, canal y estado de factura). Las tablas de Transportadoras, Motivos, WhatsApp y Destinos no tienen exportación. Las celdas que empiezan por `=`, `+`, `@` o `-` (salvo números negativos) se prefijan con `'` para evitar fórmulas en Excel. El buscador y el botón **Historial** muestran los eventos de cada guía.

Columnas de `billing`: Pedido, Cliente, Documento, Total, Tags, Nota (máx. 200 caracteres), Fecha pedido, Canal, Factura. Excluye pedidos cancelados.

Columnas de `novelty`: una fila por línea de producto (Pedido, Cliente, Documento, SKU, Vendor, Dirección envío, Ciudad destino, Guía, Transportadora, Fecha creación, Fecha actualización). El límite de 10.000 se aplica a líneas, así que puede cortar un pedido a la mitad.

La nota del pedido (`Order.note`) se guarda desde Shopify en cada sincronización; los pedidos existentes la reciben solo después de volver a sincronizarlos.

El tiempo de entrega se calcula como `lastCarrierUpdateAt − fulfillmentCreatedAt` en las guías `Entregado`. El SLA por defecto se configura con `DASHBOARD_SLA_DAYS` (5).

---

## 💬 WhatsApp

### Notificaciones

Los cambios de estado encolan mensajes en `notifications` y los crons los envían.

| Disparador | Cuándo |
|---|---|
| `paid` | Pedido pagado (se envía de inmediato desde `/receive`) |
| `invoice` | Factura detectada |
| `shipped` | De `Preparando` a `Enviado` |
| `in_transit` | `En camino` |
| `novelty` / `novelty_resolved` | Entra en `Novedad` o sale de ella |
| `delivered` | `Entregado` |

Los pedidos con recogida en tienda solo reciben `paid` e `invoice`.

Reintentos: hasta 3, a la 1 h y a las 3 h. Si el token es inválido, el intento no cuenta y se detiene el lote. Los mensajes pendientes caducan tras `NOTIFY_MAX_AGE_HOURS` (48).

Plantillas: `pnpm seed:whatsapp` las siembra sin sobrescribir las existentes. Se editan en `whatsapp_templates`; una plantilla con `enabled: false` no envía.

### Respuesta automática (línea informativa)

Cada mensaje entrante recibe la plantilla `linea_informativa` (`es_CO`, sin variables). Las reacciones y los mensajes de sistema se ignoran. Los reintentos de Meta se descartan por `wamid`. `WHATSAPP_AUTOREPLY_COOLDOWN_MIN` evita repetir la respuesta al mismo cliente.

Configuración en Meta:

1. Ve a App → WhatsApp → Configuración → Webhook.
2. Usa la URL `https://<dominio>/api/whatsapp/webhook` y como verify token el valor de `WHATSAPP_VERIFY_TOKEN`.
3. Suscribe el campo `messages`.
4. Pon la app en modo Live.
5. Verifica que la cuenta de WhatsApp Business (WABA) esté suscrita a la app con `GET /{WABA_ID}/subscribed_apps`. Si no lo está, usa `POST` en la misma ruta.

Cada POST deja en el log una línea `[whatsapp-webhook] {...}` con un resumen sin datos personales: campo, `phone_number_id` recibido y esperado, tipos de mensaje.

---

## 🔧 Variables de entorno

Ver `.env.example`. Las principales:

| Variable | Uso |
|---|---|
| `MONGODB_URI` | MongoDB Atlas |
| `JWT_SECRET`, `API_CLIENT_ID`, `API_CLIENT_SECRET`, `JWT_EXPIRES_IN` | Autenticación JWT |
| `API_KEY_SHOPIFY_FLOW`, `CRON_SECRET`, `CRON_TIME_BUDGET_MS` | Shopify Flow y crons |
| `SHOPIFY_STORE`, `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, `SHOPIFY_API_VERSION` | App de Shopify |
| `TRACKING_BROWSER_MAX`, `CARRIERS_CACHE_TTL_MS` | Rastreo |
| `EXXE_API_URL`, `EXXE_USERNAME`, `EXXE_PASSWORD` | API de Exxe Logística (Solexapi). La URL base es `https://solexapp.exxe.com.co/Solexapi/api` |
| `EXXE_NOTIFY_CUSTOMER` | `false` crea el fulfillment sin enviar correo de Shopify al cliente (`true` por defecto) |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION` | WhatsApp Cloud API |
| `WHATSAPP_NOTIFICATIONS_ENABLED` | `false` no encola ni envía (usar en Preview) |
| `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` | Webhook (el App Secret es obligatorio) |
| `WHATSAPP_AUTOREPLY_*` | Respuesta automática: activación, plantilla, idioma, cooldown |
| `DASHBOARD_SLA_DAYS` | SLA del panel |

En Vercel, después de cambiar una variable hay que hacer redeploy. Preview y Production comparten `MONGODB_URI`.

---

## 📥 Migración y seeds

```bash
pnpm seed:carriers
pnpm seed:whatsapp
pnpm normalize:carriers            # dry-run; agrega --apply para escribir
pnpm sync:carriers --dry-run       # solo reporta; sin --dry-run aplica
pnpm repair:dates --dry-run        # primero revisa; sin --dry-run escribe
pnpm repair:dates --carriers=envia,servientrega,haceb
node scripts/migrate-billing.js --file=ruta/pedidos_online.tsv --channel=pedidos_online
node scripts/migrate-billing.js --file=ruta/omnicanalidad.tsv --channel=omnicanalidad
node scripts/migrate-shipments.js --file=ruta/shipments.csv
```

`seed:carriers` solo inserta. `sync:carriers` (`scripts/sync-carrier-scrapers.js`) copia `scraperKey` desde `DEFAULT_CARRIERS` (`lib/carriers.js`) a la colección `carriers` y, para los fulfillments no entregados de las transportadoras cambiadas, pone `trackingGroup` y `trackingCarrierKey` en `null` para que `tracking-sync` los reclasifique. Con `--dry-run` solo informa, sin escribir. Úsalo tras agregar un scraper nuevo, como `interrapidisimo`.

`repair:dates` (`scripts/repair-carrier-dates.js`) corrige los `lastCarrierUpdateAt` guardados con día/mes invertidos. Solo cambia valores claramente imposibles (anteriores a la creación del fulfillment o posteriores a su última escritura `updatedAt`) cuando la versión invertida es plausible. Conserva la hora guardada (una fecha a medianoche UTC pasa a medianoche Colombia) y no toca `updatedAt`. `--carriers=` limita las transportadoras (por defecto `envia,servientrega,haceb`). Corre siempre primero con `--dry-run`.

En `shipments.csv`, exporta `_order_id` y `_fulfillment_id` como texto. Si no, la notación científica los trunca.

---

## 🧪 Tests

```bash
pnpm test                       # scrapers y batch
pnpm test:orders                # también: auth, carriers, tracking-sync, whatsapp,
pnpm test:dashboard             #   notifications, shopify-auth, whatsapp-webhook
pnpm test:exxe                  # login y tracking contra la API de Exxe
pnpm test:inter                 # scraper de Inter Rapidísimo
pnpm test:tcc                   # TCC con fixtures (tests/fixtures/17track_tcc_*.json)
pnpm test:carrier-date          # parseCarrierDate y repairSwappedDate: formatos, zona horaria y reparación
```

`test:tcc` ejecuta `node tests/test_tcc.js` con las respuestas de ejemplo de 17track guardadas en `tests/fixtures/`.

`test:inter` abre un navegador real y consulta el sitio de Inter Rapidísimo; no necesita variables de entorno propias.

`test:exxe` necesita `EXXE_API_URL`, `EXXE_USERNAME` y `EXXE_PASSWORD` en `.env`.

`test:auth` necesita `JWT_SECRET`, `API_CLIENT_ID` y `API_CLIENT_SECRET` en `.env`.
