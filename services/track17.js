import { getSharedBrowser } from "../utils/browser.js";

const RESTAPI_RE = /\/track\/restapi/;
const TRACK_HOST_RE = /(^|\.)17track\.(net|com)$/i;
const DIAG_TIMEOUT_MS = 2000;
const CHALLENGE_RE = /captcha|cf-chl|challenge|verify you are human|access denied|forbidden/i;

// Recolecta datos de diagnóstico cuando no hay resultado; nunca lanza
async function recolectarDiagnostico(page, { net, restapiSeen, lastStatus, gotoError, restapiLog = [] }) {
  const diag = {
    restapiSeen,
    lastStatus: lastStatus ?? null,
    gotoError: gotoError?.message ?? null,
    restapiLog,
    net: net.slice(-8),
  };
  const step = async (key, fn) => {
    try { diag[key] = await fn(); } catch (e) { diag[key] = `err:${e?.message ?? e}`.slice(0, 80); }
  };
  await Promise.all([
    typeof page.title === "function" ? step("title", () => page.title()) : null,
    typeof page.url === "function" ? step("url", () => page.url()) : null,
    typeof page.content === "function" ? step("challenge", async () => CHALLENGE_RE.test(await page.content())) : null,
    typeof page.evaluate === "function"
      ? step("body", async () => String(await page.evaluate(() => document.body?.innerText ?? "")).slice(0, 200))
      : null,
    typeof page.evaluate === "function" ? step("webdriver", () => page.evaluate(() => navigator.webdriver)) : null,
    typeof page.evaluate === "function" ? step("ua", async () => String(await page.evaluate(() => navigator.userAgent)).slice(0, 60)) : null,
  ].filter(Boolean));
  return diag;
}

/**
 * Normaliza los estados de 17track.net
 */
export function normalizarEstado17track(texto) {
  const e = (texto || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim();

  if (/no entregad|novedad|devoluc|devuelt|incidenci|retenid|cancelad|fallid|siniestr/.test(e)) {
    return "Novedad";
  }
  if (/entregad/.test(e)) return "Entregado";
  if (/no despachad|pendiente de despacho|programad|recogid|recibimos/.test(e)) return "Enviado";
  if (!e) return null;
  return "En camino";
}

// NotFound -> null; Delivered/DeliveryFailure/Exception -> enum; texto Novedad/Enviado sobrescribe;
// enum conocido -> enum; Expired, undefined y desconocidos -> null
export const STATUS_17TRACK = {
  InfoReceived: "Enviado",
  InTransit: "En camino",
  OutForDelivery: "En camino",
  AvailableForPickup: "En camino",
  Delivered: "Entregado",
  DeliveryFailure: "Novedad",
  Exception: "Novedad",
};

export function mapStatus17track(status, description) {
  if (status === "NotFound") return null;
  if (["Delivered", "DeliveryFailure", "Exception"].includes(status)) {
    return STATUS_17TRACK[status];
  }
  const t = normalizarEstado17track(description);
  // el texto nunca produce 'Entregado': solo status === 'Delivered'
  if (["Novedad", "Enviado"].includes(t)) return t;
  const fromEnum = STATUS_17TRACK[status];
  if (fromEnum) return fromEnum;
  // status fuera del enum (Expired, undefined, desconocido): solo Novedad/Enviado ya retornaron arriba
  return null;
}

export function parse17trackResponse(json, guia) {
  const s =
    json?.shipments?.find((x) => String(x.number) === String(guia)) ??
    json?.shipments?.[0];
  if (!s || s.code !== 200 || !s.shipment) return null;
  const sh = s.shipment;
  const ev = sh.latest_event ?? sh.tracking?.providers?.[0]?.events?.[0] ?? null;
  const estadoActual = mapStatus17track(sh.latest_status?.status, ev?.description);
  if (!estadoActual) return null;
  const fechaActualizacion = ev?.time_iso || ev?.time_utc || null;
  return {
    estadoActual,
    estadoOriginal: ev?.description?.trim() || sh.latest_status?.status || "",
    fechaActualizacion,
    fechaEnvio: null,
    fechaEntrega: estadoActual === "Entregado" ? fechaActualizacion : null,
  };
}

/**
 * Consulta el tracking de una guía a través de 17track.net
 * Intercepta la respuesta XHR /track/restapi en vez de leer el DOM.
 * @param {string} guia - Número de guía
 * @param {object} opts
 * @param {number|string} opts.carrierCode - código de transportadora en 17track (fc=)
 * @param {string} [opts.tag] - etiqueta para logs
 * @param {number} [opts.deadlineMs] - desde goto hasta resultado; < timeout por ítem
 * @param {number} [opts.gotoTimeoutMs]
 * @param {number} [opts.timeoutMs] - presupuesto total del ítem (se reserva 1500ms de margen)
 * @param {Function} [opts.getBrowser] - inyección del navegador (tests)
 * @returns {Promise<object|null>} null si falla (nunca lanza)
 */
export async function consultarGuia17track(
  guia,
  { carrierCode, tag = "17track", deadlineMs = 14000, gotoTimeoutMs = 10000, timeoutMs, getBrowser = getSharedBrowser } = {}
) {
  const startedAt = Date.now();
  const budget = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.min(deadlineMs, timeoutMs - 1500)
    : deadlineMs;
  if (budget <= 0) return null;
  const deadline = startedAt + budget;

  let context = null;
  let timer = null;
  let hashWatch = null;
  let stopped = false;

  try {
    const browser = await getBrowser();
    context = await browser.createBrowserContext();
    const page = await context.newPage();

    let lastStatus = null;
    let lastParsed = null;
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });

    // diagnóstico: últimas respuestas/fallos de 17track
    const net = [];
    let restapiSeen = 0;
    const restapiLog = [];
    const pushNet = (m, s, rawUrl) => {
      try {
        const u = String(rawUrl).split(/[?#]/)[0].slice(0, 120);
        if (!TRACK_HOST_RE.test(new URL(rawUrl).hostname)) return;
        net.push({ m, s, u });
        if (net.length > 15) net.shift();
      } catch {}
    };
    page.on("response", (r) => {
      try {
        const u = r.url();
        if (RESTAPI_RE.test(u)) restapiSeen++;
        pushNet(r.request().method(), r.status(), u);
      } catch {}
    });
    page.on("requestfailed", (req) => {
      try {
        pushNet(req.method(), "failed:" + (req.failure()?.errorText ?? ""), req.url());
      } catch {}
    });

    page.on("response", async (r) => {
      if (!RESTAPI_RE.test(r.url())) return;
      const method = r.request().method();
      const entry = { status: typeof r.status === "function" ? r.status() : null, method, ok: false };
      restapiLog.push(entry);
      if (restapiLog.length > 3) restapiLog.shift();
      if (method !== "POST") return;
      try {
        // el cuerpo se lee una sola vez como texto y luego se parsea
        const text = typeof r.text === "function" ? await r.text() : JSON.stringify(await r.json());
        entry.snippet = String(text).slice(0, 400);
        const json = JSON.parse(text);
        entry.ok = true;
        entry.meta = json?.meta?.code ?? json?.meta;
        entry.shipState = json?.shipments?.map?.((x) => x.state + ":" + x.code);
        lastStatus =
          json?.shipments?.[0]?.shipment?.latest_status?.status ??
          json?.shipments?.[0]?.code ??
          lastStatus;
        const p = parse17trackResponse(json, guia);
        const s =
          json?.shipments?.find((x) => String(x.number) === String(guia)) ??
          json?.shipments?.[0];
        if (!p) {
          // respuesta final sin mapeo (ej. NotFound): salir ya; si no, seguir escuchando (17track vuelve a consultar)
          if (s?.state === "Success") resolveDone(null);
          return;
        }
        // datos finales: resolver ya; si no, guardar y seguir escuchando
        if (s?.state === "Success") resolveDone(p);
        else lastParsed = p;
      } catch (e) {
        entry.err = String(e?.message ?? e).slice(0, 100);
      }
    });

    const url = `https://t.17track.net/es#nums=${guia}&fc=${carrierCode}`;
    let gotoError = null;
    const gotoTimeout = Math.max(1000, Math.min(gotoTimeoutMs, deadline - Date.now()));
    // un timeout de goto no descarta un resultado ya recibido; la carrera decide
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: gotoTimeout }).catch((e) => { gotoError = e; });

    // Cloudflare puede redirigir sin el hash (#nums=...): si pasó el challenge y la URL no lo trae, recargar una vez
    let hashRetried = false;
    const isChallenge = async () => {
      const title = await page.title();
      if (/just a moment|un momento|attention required/i.test(title)) return true;
      if (page.url().includes("cf-chl")) return true;
      return Boolean(await page.$("#challenge-form").catch(() => null));
    };
    hashWatch = setInterval(async () => {
      try {
        if (hashRetried || stopped || page.isClosed()) return;
        if (await isChallenge()) return;
        if (stopped) return;
        hashRetried = true;
        if (page.url().includes("nums=")) return;
        const left = deadline - Date.now();
        if (left > 2000) await page.goto(url, { waitUntil: "domcontentloaded", timeout: left - 1000 }).catch(() => {});
      } catch {}
    }, 1000);

    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
    });
    const result = (await Promise.race([done, timeout])) ?? lastParsed;
    clearTimeout(timer);
    stopped = true;
    clearInterval(hashWatch);

    if (!result) {
      console.warn(
        `[${tag}] Sin datos para la guía ${guia} (${lastStatus ?? "sin respuesta restapi"})` +
          (gotoError ? ` goto: ${gotoError.message}` : "")
      );
      try {
        let dt;
        const diag = await Promise.race([
          recolectarDiagnostico(page, { net, restapiSeen, lastStatus, gotoError, restapiLog }),
          new Promise((resolve) => { dt = setTimeout(() => resolve({ timeout: true, net: net.slice(-8), restapiLog }), DIAG_TIMEOUT_MS); }),
        ]);
        clearTimeout(dt);
        console.warn(`[${tag}] Diagnóstico ${guia}: ${JSON.stringify(diag)}`);
      } catch {}
      return null;
    }
    console.log(`[${tag}] Guía ${guia}: ${result.estadoActual} (${result.estadoOriginal})`);
    return result;
  } catch (error) {
    console.error(`[${tag}] Error consultando guía ${guia} en 17track:`, error.message);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
    stopped = true;
    if (hashWatch) clearInterval(hashWatch);
    if (context) {
      await context.close().catch(() => {});
    }
  }
}
