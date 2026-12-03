# 📦 Servientrega Track API

API REST construida con **Express.js** para consultar el estado de guías de envío en múltiples transportadoras colombianas. Soporta scraping y consultas a APIs externas de forma asíncrona y paralela.

---

## 🚀 Transportadoras soportadas

| Transportadora | Método | Identificador |
|---|---|---|
| Servientrega | API REST | `servientrega` |
| Aldía Logística | Web Scraping (axios) | `aldia` |
| Solex App | Web Scraping (axios) | `solexapp` |
| Coordinadora | Web Scraping (puppeteer) | `coordinadora` |
| Envia.co | Web Scraping (puppeteer) | `envia` |
| Rápido Ochoa | Web Scraping (puppeteer) | `rapidoochoa` |
| TCC | Web Scraping (puppeteer) | `tcc` |
| Veloenvios | Web Scraping (puppeteer) | `veloenvios` |
| Transprensa | Web Scraping (camoufox) | `transprensa` |
| Haceb | Web Scraping (puppeteer) | `haceb` |

---

## 🛠️ Stack tecnológico

- **Runtime**: Node.js (ES Modules)
- **Framework**: Express 5
- **HTTP Client**: Axios
- **Scraping Headless**: Puppeteer (Stealth) / Playwright
- **Ultra-Stealth Engine**: Camoufox (para sitios con alta restricción)
- **Middlewares**: CORS, Morgan, dotenv
- **Package manager**: pnpm

---

## 📁 Estructura del proyecto

```
tracking-web-scraping-service/
├── src/
│   ├── index.js              # Punto de entrada
│   ├── app.js                # Configuración de Express
│   ├── routes/
│   │   └── tracking.js       # Endpoints de rastreo
│   ├── services/
│   │   ├── servientrega.js   # API Servientrega
│   │   ├── aldia.js          # Scraping Aldía
│   │   ├── solex.js          # Scraping Solex
│   │   ├── coordinadora.js   # Scraping Coordinadora
│   │   ├── envia.js          # Scraping Envía
│   │   ├── rapidoochoa.js    # Scraping Rápido Ochoa
│   │   ├── tcc.js            # Scraping TCC
│   │   ├── veloenvios.js     # Scraping Veloenvios
│   │   ├── transprensa.js    # Scraping Transprensa (Camoufox)
│   │   └── haceb.js          # Scraping Haceb
│   ├── utils/
│   │   ├── browser.js        # Gestión de navegadores (Stealth, Camoufox)
│   │   ├── fileUtils.js      # Utilidades de archivos
│   │   └── htmlParser.js     # Parseo de HTML con Cheerio
│   └── config/
│       └── constants.js      # URLs y constantes
├── assets/                   # Recursos y resultados
├── tests/                    # Suites de pruebas por servicio
├── .env                      # Variables de entorno
└── package.json
```

---

## ⚙️ Instalación

```bash
# Instalar dependencias
pnpm install

# Instalar navegadores necesarios
npx playwright install firefox
```

---

## 🔐 Autenticación JWT

Todos los endpoints bajo `/api/tracking/*` están protegidos mediante **JWT (JSON Web Tokens)**.

### 1. Obtener Token de Acceso

```http
POST /api/auth/token
Content-Type: application/json

{
  "clientId": "tracking_admin",
  "clientSecret": "tracking_secret_2026"
}
```

**Respuesta de ejemplo (200 OK):**
```json
{
  "success": true,
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "tokenType": "Bearer",
  "expiresIn": "24h"
}
```

> **Configuración en `.env`:**
> - `JWT_SECRET`: Clave secreta de firma.
> - `API_CLIENT_ID`: ID del cliente permitido.
> - `API_CLIENT_SECRET`: Secreto del cliente.
> - `REQUIRE_AUTH`: `true` (por defecto) o `false` para desactivar la verificación en entornos locales.

---

### 2. Usar el Token en peticiones protegidas

Incluir el token en la cabecera `Authorization`:
```http
Authorization: Bearer <TU_TOKEN_JWT>
```

---

## 📡 Endpoints

### Consultar una guía específica

```
GET /api/tracking/:guia/:transportadora
```

**Transportadoras aceptadas:**
`servientrega`, `aldia`, `solexapp`, `coordinadora`, `envia`, `rapidoochoa`, `tcc`, `veloenvios`, `transprensa`, `haceb`, `mabe`.

---

### Consultar guías por lote (Batch)

```
POST /api/tracking/batch
```

Procesa múltiples guías de diferentes transportadoras en paralelo con control de concurrencia.

**Cuerpo de la petición (JSON):**
```json
{
  "concurrency": 3,
  "items": [
    { "guia": "222602956225", "transportadora": "aldia" },
    { "guia": "987654321", "transportadora": "servientrega" }
  ]
}
```

**Respuesta de ejemplo:**
```json
{
  "success": true,
  "total": 2,
  "processed": 2,
  "successful": 2,
  "failed": 0,
  "results": [
    {
      "guia": "222602956225",
      "transportadora": "aldia",
      "success": true,
      "data": { ... }
    },
    {
      "guia": "987654321",
      "transportadora": "servientrega",
      "success": true,
      "data": { ... }
    }
  ]
}
```

---

## 🧪 Tests

```bash
# Ejecutar en desarrollo
pnpm run dev

# Ejecutar en modo DEBUG (los navegadores de los scrapers se abrirán de forma visible)
pnpm run debug

# Ejecutar todos los tests
pnpm test

# O ejecutar uno específico
node tests/test_veloenvios.js
```

---

## 📝 Notas técnicas

- **Stealth Mode**: Se utiliza `puppeteer-extra-plugin-stealth` para evadir detecciones de bots básicas.
- **Camoufox**: Implementado específicamente para **Transprensa** debido a sus estrictas políticas de seguridad.
- **Arquitectura**: Cada servicio es independiente y devuelve un formato estandarizado para facilitar la integración.

---

## 💬 Notificaciones WhatsApp

Envío de mensajes (WhatsApp Cloud API) según el estado del pedido. Variables de entorno:

- `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION` (por defecto `v25.0`)
- `WHATSAPP_TRACKING_URL`: enlace de seguimiento enviado al cliente
- `WHATSAPP_MAX_PER_RUN` (50): máximo de mensajes por corrida
- `NOTIFY_MAX_AGE_HOURS` (48): edad máxima de un evento para notificarlo
- `WHATSAPP_TEMPLATES_CACHE_TTL_MS` (300000): caché de plantillas
- `WHATSAPP_NOTIFICATIONS_ENABLED` (true): con `false` no se encolan ni se envían notificaciones. Usar en Preview.

### Respuesta automática (línea informativa)

Webhook `GET|POST /api/whatsapp/webhook`. Cada mensaje entrante recibe la plantilla `linea_informativa` (sin variables). Los reintentos de Meta se descartan por `wamid` (colección `whatsapp_inbound`, TTL 30 días).

- `WHATSAPP_VERIFY_TOKEN`: token de verificación configurado en Meta
- `WHATSAPP_APP_SECRET`: App Secret de Meta, valida `X-Hub-Signature-256` (obligatorio)
- `WHATSAPP_AUTOREPLY_ENABLED` (true), `WHATSAPP_AUTOREPLY_TEMPLATE` (`linea_informativa`), `WHATSAPP_AUTOREPLY_LANGUAGE` (`es_CO`)
- `WHATSAPP_AUTOREPLY_COOLDOWN_MIN` (0): minutos sin repetir la respuesta al mismo cliente

Configuración en Meta: App → WhatsApp → Configuración → Webhook. URL `https://<dominio>/api/whatsapp/webhook`, token = `WHATSAPP_VERIFY_TOKEN`, suscribir el campo `messages`.

Plantillas: `pnpm seed:whatsapp` las siembra sin sobrescribir las existentes. Se editan en MongoDB Atlas, colección `whatsapp_templates`, con los campos `key`, `name`, `language`, `params` y `enabled`. Una plantilla con `enabled: false` no envía mensajes.

## 🔐 Instalación de la app de Shopify (OAuth)

La app es una custom app de Partners instalada en una tienda fuera de la organización, por lo que no existe un token `shpat_` estático. Se usa OAuth con tokens offline con expiración.

1. Definir `SHOPIFY_STORE`, `SHOPIFY_CLIENT_ID` y `SHOPIFY_CLIENT_SECRET` (y opcionalmente `SHOPIFY_APP_URL`).
2. Ejecutar `shopify app deploy` para publicar `application_url` y `redirect_urls`.
3. Abrir `/api/shopify/install` en el navegador y aprobar la instalación.
4. Los tokens se guardan en MongoDB (colección `shopify_sessions`) y se refrescan automáticamente (el access token dura 1 hora; el refresh token rota en cada refresco).
5. Si el refresh token muere (90 días sin uso o respuesta 401), volver a abrir `/api/shopify/install`.

`SHOPIFY_ADMIN_ACCESS_TOKEN` queda como override legacy: si está definido se usa y se omite OAuth.

Nota: una custom app de Partners fuera de la organización requiere allowlist de IPs en Shopify (ASN 14618, 16509, United States).

## 📊 Panel embebido en Shopify

La app se abre dentro del admin de Shopify (`embedded = true`, `application_url = /app`). La página usa App Bridge y Polaris web components; los datos salen de `GET /api/dashboard/metrics`, autenticado con el session token de App Bridge (JWT HS256 firmado con `SHOPIFY_CLIENT_SECRET`, `aud` = `SHOPIFY_CLIENT_ID`, `dest` = `SHOPIFY_STORE`).

Parámetros: `days` (30) o `from`/`to` (`YYYY-MM-DD`, hora Colombia), `stuckDays` (5), `slaDays` (`DASHBOARD_SLA_DAYS`, 5).

KPIs: pedidos, ventas, ticket promedio, facturados vs sin facturar (por canal y por día), guías por estado (periodo y actual), envíos y tiempo promedio de entrega por transportadora, % dentro de SLA, novedades (abiertas, motivos, tasa por transportadora, tiempo de resolución), envíos atascados, tiempos internos (pago → factura, factura → despacho), notificaciones WhatsApp y destinos principales.

Cada tabla tiene **Exportar CSV** (separador `;`, UTF-8 con BOM para Excel). Listas completas (hasta 10.000 filas): `GET /api/dashboard/export/:dataset` con `shipments` (envíos del periodo), `novelty` o `stuck`.

Historial de una guía: buscador por guía o número de pedido (`GET /api/dashboard/shipments?q=`) y botón **Historial** en las listas (`GET /api/dashboard/shipments/:id/events`, eventos de la guía y del pedido).

Tiempo de entrega = `lastCarrierUpdateAt − fulfillmentCreatedAt` en guías `Entregado`. Tras cambiar `shopify.app.toml`, publicar con `shopify app deploy`.

## 🚚 Diccionario de transportadoras

Colección `carriers` en MongoDB. `key` es el dominio sin TLD en minúsculas. `pnpm seed:carriers` la siembra sin sobrescribir ediciones manuales. Se cachea 5 minutos (`CARRIERS_CACHE_TTL_MS`, 300000 ms).
