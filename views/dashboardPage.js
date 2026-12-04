// Página del panel embebido en el admin de Shopify (App Bridge + Polaris web components).
// Los datos se piden a /api/dashboard/metrics con el session token de App Bridge.

const escapeAttr = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function renderDashboardPage({ apiKey }) {
    return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="shopify-api-key" content="${escapeAttr(apiKey)}" />
<title>Tracking Madecentro</title>
<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>
<script src="https://cdn.shopify.com/shopifycloud/polaris.js"></script>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.js"></script>
<style>
  :root { --p-bg:#F5F5F5; --p-surface:#fff; --p-border:#e4e1de; --p-text:#4D4C4C; --p-muted:#6f6d6d; --p-accent:#F18519; --p-accent-strong:#B35C08; --p-accent-bg:#FEF1E5; --p-secondary:#BD1D54; --p-info:#4D4C4C; --p-info-2:#E99114; --p-success:#29845a; --p-warning:#9A5B00; --p-warning-bg:#FDF1DC; --p-critical:#BD1D54; --p-critical-bg:#FBE8EF; --p-neutral:#8a8a8a; }
  .search-sec { display: block; background: var(--p-accent-bg); border-left: 4px solid var(--p-accent); border-radius: 12px; color: var(--p-accent-strong); }
  .search-sec .scroll { color: var(--p-text); }
  body { margin: 0; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; }
  .kpi { background: var(--p-surface); border: 1px solid var(--p-border); border-radius: 12px; padding: 12px 14px; }
  .kpi .label { font-size: 12px; color: var(--p-muted); }
  .kpi .value { font-size: 22px; font-weight: 650; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .kpi .hint { font-size: 11px; color: var(--p-neutral); margin-top: 2px; }
  .kpi.warn .value { color: var(--p-warning); }
  .kpi.crit .value { color: var(--p-critical); }
  .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
  .chart { position: relative; height: 260px; }
  table.t { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.t th, table.t td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--p-border); white-space: nowrap; }
  table.t th { font-weight: 600; color: var(--p-text); background: var(--p-bg); position: sticky; top: 0; }
  table.t td.num, table.t th.num { text-align: right; }
  .scroll { max-height: 380px; overflow: auto; }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; }
  .filters label { display: flex; flex-direction: column; font-size: 12px; color: var(--p-muted); gap: 4px; }
  .filters input, .filters select { font: inherit; padding: 6px 8px; border: 1px solid var(--p-border); border-radius: 8px; }
  .muted { color: var(--p-neutral); font-size: 12px; }
  .err { color: var(--p-critical); }
  a { color: var(--p-accent-strong); }
  .bar { display: flex; justify-content: flex-end; gap: 8px; margin: 8px 0 4px; }
  button.lnk { background: none; border: 1px solid var(--p-border); border-radius: 8px; padding: 3px 10px; font: inherit; font-size: 12px; cursor: pointer; color: var(--p-accent-strong); }
  button.lnk:hover { background: var(--p-bg); }
  body, dialog#hist { font-family: -apple-system, BlinkMacSystemFont, "San Francisco", "Segoe UI", Roboto, "Helvetica Neue", sans-serif; }
  dialog#hist { width: min(900px, 95vw); border: none; border-radius: 12px; padding: 0; box-shadow: 0 10px 40px rgba(0,0,0,.25); }
  dialog#hist::backdrop { background: rgba(0,0,0,.35); }
  .dlg-head { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-bottom: 1px solid var(--p-border); }
  .dlg-body { padding: 12px 16px 16px; max-height: 70vh; overflow: auto; }
  .meta { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 6px 16px; font-size: 13px; margin-bottom: 12px; }
  .meta b { color: var(--p-muted); font-weight: 500; }
  .search { display: flex; gap: 8px; align-items: center; }
  .search-lg { font: inherit; font-size: 16px; padding: 12px 14px; border: 2px solid var(--p-accent); border-radius: 10px; flex: 1; }
  .foot { text-align: center; color: var(--p-muted); font-size: 12px; padding: 16px 0; }
  dialog#billingDlg { width: min(420px, 95vw); border: none; border-radius: 12px; padding: 0; box-shadow: 0 10px 40px rgba(0,0,0,.25); font-family: inherit; }
  dialog#billingDlg::backdrop { background: rgba(0,0,0,.35); }
  .form { display: flex; flex-direction: column; gap: 10px; }
  .form label { display: flex; flex-direction: column; font-size: 12px; color: var(--p-muted); gap: 4px; }
  .form input, .form select { font: inherit; padding: 6px 8px; border: 1px solid var(--p-border); border-radius: 8px; }
</style>
</head>
<body>
<s-page heading="Panel de envíos y pedidos">
  <s-section class="search-sec" heading="Buscar guía o pedido">
    <div class="search">
      <input id="q" class="search-lg" placeholder="Número de guía o de pedido (mín. 3 caracteres)" />
      <s-button id="searchBtn" variant="primary">Buscar</s-button>
    </div>
    <div class="scroll" id="tblSearch" style="margin-top:8px"></div>
  </s-section>

  <s-section>
    <div class="filters">
      <label>Periodo
        <select id="preset">
          <option value="7">Últimos 7 días</option>
          <option value="30" selected>Últimos 30 días</option>
          <option value="90">Últimos 90 días</option>
          <option value="180">Últimos 180 días</option>
          <option value="365">Último año</option>
          <option value="custom">Personalizado</option>
        </select>
      </label>
      <label>Desde <input type="date" id="from" disabled /></label>
      <label>Hasta <input type="date" id="to" disabled /></label>
      <label>Atascado si sin movimiento (días) <input type="number" id="stuckDays" min="1" max="60" value="5" style="width:80px" /></label>
      <label>SLA entrega (días) <input type="number" id="slaDays" min="1" max="60" value="5" style="width:80px" /></label>
      <s-button id="apply" variant="primary">Actualizar</s-button>
    </div>
    <p class="muted" id="rangeInfo"></p>
    <p class="err" id="error"></p>
  </s-section>

  <s-section heading="Resumen"><div class="kpis" id="kpis"></div></s-section>

  <s-section heading="Facturación">
    <div class="two">
      <div class="chart"><canvas id="chInvoice"></canvas></div>
      <div class="chart"><canvas id="chDaily"></canvas></div>
    </div>
    <div id="tblChannel"></div>
    <div class="bar"><button class="lnk" id="billingOpen">Exportar pedidos (CSV)</button></div>
  </s-section>

  <s-section heading="Guías por estado">
    <div class="two">
      <div><p class="muted">Envíos creados en el periodo</p><div class="chart"><canvas id="chStatus"></canvas></div></div>
      <div><p class="muted">Estado actual de todas las guías</p><div class="chart"><canvas id="chStatusNow"></canvas></div></div>
    </div>
  </s-section>

  <s-section heading="Transportadoras">
    <div class="two">
      <div class="chart"><canvas id="chCarrierShip"></canvas></div>
      <div class="chart"><canvas id="chCarrierDays"></canvas></div>
    </div>
    <div class="bar"><button class="lnk" data-export="shipments">Exportar todos los envíos del periodo (CSV)</button></div>
    <div class="scroll" id="tblCarriers"></div>
    <p class="muted">Tiempo de entrega = creación del envío hasta la última actualización de la transportadora en guías entregadas.</p>
  </s-section>

  <s-section heading="Novedades">
    <div class="kpis" id="kpisNovelty"></div>
    <div class="two" style="margin-top:12px">
      <div><p class="muted">Motivos más frecuentes (periodo)</p><div id="tblReasons"></div></div>
      <div><p class="muted">Novedades por transportadora (periodo)</p><div class="chart"><canvas id="chNoveltyRate"></canvas></div></div>
    </div>
    <p class="muted">Guías en novedad ahora (50 más recientes)</p>
    <div class="scroll" id="tblNovelty"></div>
  </s-section>

  <s-section heading="Envíos atascados">
    <p class="muted" id="stuckInfo"></p>
    <div class="two">
      <div class="chart"><canvas id="chStuck"></canvas></div>
      <div class="scroll" id="tblStuck"></div>
    </div>
  </s-section>

  <s-section heading="Tiempos internos"><div class="kpis" id="kpisInternal"></div>
    <p class="muted">Pago → factura: desde el pago hasta que se detecta la factura. Factura → despacho: hasta la primera guía.</p>
  </s-section>

  <s-section heading="WhatsApp">
    <div class="kpis" id="kpisWa"></div>
    <div class="scroll" id="tblWa" style="margin-top:12px"></div>
  </s-section>

  <s-section heading="Destinos">
    <div class="two">
      <div class="chart"><canvas id="chCities"></canvas></div>
      <div id="tblCities"></div>
    </div>
  </s-section>
</s-page>
<footer class="foot" id="foot"></footer>

<dialog id="billingDlg">
  <div class="dlg-head"><strong>Exportar pedidos</strong><button class="lnk" id="billingClose">Cerrar</button></div>
  <div class="dlg-body form">
    <label>Desde <input type="date" id="bFrom" /></label>
    <label>Hasta <input type="date" id="bTo" /></label>
    <label>Canal
      <select id="bChannel">
        <option value="all">Todos</option>
        <option value="pedidos_online">Pedidos online</option>
        <option value="omnicanalidad">Omnicanalidad</option>
      </select>
    </label>
    <label>Facturación
      <select id="bInvoice">
        <option value="all">Todos</option>
        <option value="invoiced">Facturados</option>
        <option value="not_invoiced">Sin facturar</option>
      </select>
    </label>
    <p class="err" id="bError"></p>
    <div class="bar"><button class="lnk" id="billingCancel">Cancelar</button><button class="lnk" id="billingGo">Exportar</button></div>
  </div>
</dialog>

<dialog id="hist">
  <div class="dlg-head"><strong id="histTitle">Historial de la guía</strong><button class="lnk" id="histClose">Cerrar</button></div>
  <div class="dlg-body"><div class="meta" id="histMeta"></div><div id="histEvents"></div></div>
</dialog>

<script>
(function () {
  const $ = (id) => document.getElementById(id);
  const nf = new Intl.NumberFormat('es-CO');
  const cf = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 1 });
  const compactMoney = (v) => (Math.abs(v) >= 1e9 ? '$' + nf1.format(v / 1e9) + 'B' : Math.abs(v) >= 1e6 ? '$' + nf1.format(v / 1e6) + 'M' : cf.format(v));
  const df = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeZone: 'America/Bogota' });
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const num = (v) => (v === null || v === undefined ? '—' : nf.format(v));
  const pctf = (v) => (v === null || v === undefined ? '—' : nf.format(v) + ' %');
  const days = (v) => (v === null || v === undefined ? '—' : nf.format(v) + ' d');
  const hours = (v) => (v === null || v === undefined ? '—' : v >= 48 ? nf.format(+(v / 24).toFixed(1)) + ' d' : nf.format(v) + ' h');
  const date = (v) => (v ? df.format(new Date(v)) : '—');
  const STATUS = ['Preparando', 'Enviado', 'En camino', 'Novedad', 'Entregado'];
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const STATUS_COLORS = { Preparando: cssVar('--p-neutral'), Enviado: cssVar('--p-text'), 'En camino': cssVar('--p-accent'), Novedad: cssVar('--p-secondary'), Entregado: cssVar('--p-success') };
  const TRIGGERS = { paid: 'Pagado', invoice: 'Facturado', shipped: 'Enviado', in_transit: 'En camino', novelty: 'Novedad', novelty_resolved: 'Novedad resuelta', delivered: 'Entregado' };
  const charts = {};

  function chart(id, config) {
    if (charts[id]) charts[id].destroy();
    config.options = Object.assign({ responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }, config.options || {});
    charts[id] = new Chart($(id), config);
  }

  function kpi(label, value, hint, tone, title) {
    return '<div class="kpi ' + (tone || '') + '"><div class="label">' + esc(label) + '</div><div class="value"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + esc(value) + '</div>' + (hint ? '<div class="hint">' + esc(hint) + '</div>' : '') + '</div>';
  }

  const csvTables = {};
  let tableSeq = 0;
  // Tabla con botón de exportación CSV (datos ya cargados). opts.full = dataset del servidor (lista completa)
  function table(cols, rows, opts) {
    opts = opts || {};
    if (!rows.length) return '<p class="muted">Sin datos.</p>';
    if (opts.noExport) return tableHtml(cols, rows);
    const key = 't' + (++tableSeq);
    csvTables[key] = { cols: cols, rows: rows, name: opts.name || 'tabla' };
    const bar = '<div class="bar">' +
      (opts.full ? '<button class="lnk" data-export="' + esc(opts.full) + '">Exportar lista completa (CSV)</button>' : '') +
      '<button class="lnk" data-csv="' + key + '">Exportar CSV</button></div>';
    return bar + tableHtml(cols, rows);
  }

  function tableHtml(cols, rows) {
    const head = cols.map((c) => '<th class="' + (c.num ? 'num' : '') + '">' + esc(c.label) + '</th>').join('');
    const body = rows.map((r) => '<tr>' + cols.map((c) => '<td class="' + (c.num ? 'num' : '') + '">' + (c.html ? c.html(r) : esc(c.value(r))) + '</td>').join('') + '</tr>').join('');
    return '<table class="t"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  const orderLink = (r) => '<a href="shopify://admin/orders/' + encodeURIComponent(r.orderId) + '" target="_top">' + esc(r.orderNumber || r.orderId) + '</a>';
  const guideLink = (r) => r.trackingUrl ? '<a href="' + esc(r.trackingUrl) + '" target="_blank" rel="noopener">' + esc(r.trackingNumber) + '</a>' : esc(r.trackingNumber);
  const shipCols = [
    { label: 'Pedido', html: orderLink, csv: (r) => r.orderNumber || r.orderId },
    { label: 'Cliente', value: (r) => r.customer },
    { label: 'Ciudad', value: (r) => r.city },
    { label: 'Transportadora', value: (r) => r.carrier },
    { label: 'Guía', html: guideLink, csv: (r) => r.trackingNumber },
    { label: 'Estado', value: (r) => r.status },
    { label: 'Detalle', value: (r) => r.estadoOriginal },
    { label: 'Creado', value: (r) => date(r.fulfillmentCreatedAt), csv: (r) => r.fulfillmentCreatedAt },
    { label: 'Últ. movimiento', value: (r) => date(r.lastCarrierUpdateAt), csv: (r) => r.lastCarrierUpdateAt },
    { label: '', noCsv: true, html: (r) => '<button class="lnk" data-hist="' + esc(r._id) + '">Historial</button>' },
  ];

  function csvCell(v) {
    const s = v === null || v === undefined ? '' : String(v);
    return /[;"\\r\\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function exportLocal(key) {
    const t = csvTables[key];
    if (!t) return;
    const cols = t.cols.filter((c) => !c.noCsv);
    const lines = [cols.map((c) => csvCell(c.label)).join(';')];
    t.rows.forEach((r) => lines.push(cols.map((c) => csvCell(c.csv ? c.csv(r) : c.value(r))).join(';')));
    download(new Blob(['\\uFEFF' + lines.join('\\r\\n')], { type: 'text/csv;charset=utf-8' }), t.name + '-' + new Date().toISOString().slice(0, 10) + '.csv');
  }

  async function authFetch(path) {
    const token = await shopify.idToken();
    return fetch(path, { headers: { Authorization: 'Bearer ' + token } });
  }

  async function exportRemote(dataset, btn, qs) {
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Generando…';
    try {
      const r = await authFetch('/api/dashboard/export/' + encodeURIComponent(dataset) + '?' + (qs || params()));
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || 'HTTP ' + r.status);
      download(await r.blob(), dataset + '-' + new Date().toISOString().slice(0, 10) + '.csv');
      if (r.headers.get('X-Truncated') === 'true') shopify.toast.show('Exportación limitada a 10.000 filas');
      return true;
    } catch (e) {
      shopify.toast.show('No se pudo exportar: ' + e.message, { isError: true });
      return false;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  const EVENT_LABELS = {
    ORDER_CREATED: 'Pedido creado', ORDER_UPDATED: 'Pedido actualizado', INVOICE_UPDATED: 'Factura',
    FULFILLMENT_CREATED: 'Envío creado', FULFILLMENT_UPDATED: 'Envío actualizado', STATUS_CHANGED: 'Cambio de estado',
    NOTIFICATION_SENT: 'WhatsApp enviado', NOTIFICATION_FAILED: 'WhatsApp fallido',
  };
  const SOURCE_LABELS = {
    shopify_flow: 'Shopify Flow', cron_fulfillments: 'Cron envíos', cron_invoices: 'Cron facturas', cron_tracking: 'Cron tracking',
    cron_notifications: 'Cron WhatsApp', scraper: 'Scraper', manual: 'Manual', migration: 'Migración',
  };
  const dtf = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Bogota' });
  const fmtVal = (v) => (v === null || v === undefined || v === '' ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

  async function openHistory(id) {
    const dlg = $('hist');
    $('histTitle').textContent = 'Historial de la guía';
    $('histMeta').innerHTML = '';
    $('histEvents').innerHTML = '<p class="muted">Cargando…</p>';
    dlg.showModal();
    try {
      const r = await authFetch('/api/dashboard/shipments/' + encodeURIComponent(id) + '/events');
      const body = await r.json();
      if (!r.ok || !body.success) throw new Error(body.message || 'HTTP ' + r.status);
      const s = body.data.shipment;
      $('histTitle').textContent = 'Guía ' + (s.trackingNumber || '(sin número)') + ' · ' + (s.carrier || '');
      $('histMeta').innerHTML = [
        ['Pedido', orderLink(s)], ['Cliente', esc(s.customer)], ['Ciudad', esc(s.city)], ['Estado', esc(s.status)],
        ['Detalle', esc(s.estadoOriginal)], ['Guía', guideLink(s)], ['Creado', esc(date(s.fulfillmentCreatedAt))],
        ['Último movimiento', esc(date(s.lastCarrierUpdateAt))],
      ].map((m) => '<div><b>' + m[0] + ':</b> ' + (m[1] || '—') + '</div>').join('');
      const evCols = [
        { label: 'Fecha', value: (e) => dtf.format(new Date(e.occurredAt)), csv: (e) => e.occurredAt },
        { label: 'Evento', value: (e) => EVENT_LABELS[e.type] || e.type },
        { label: 'Ámbito', value: (e) => (e.scope === 'guia' ? 'Guía' : 'Pedido') },
        { label: 'Campo', value: (e) => e.field },
        { label: 'Antes', value: (e) => fmtVal(e.previousValue) },
        { label: 'Después', value: (e) => fmtVal(e.newValue) },
        { label: 'Detalle transportadora', value: (e) => e.estadoOriginal },
        { label: 'Origen', value: (e) => SOURCE_LABELS[e.source] || e.source },
      ];
      $('histEvents').innerHTML = table(evCols, body.data.events, { name: 'historial-' + (s.trackingNumber || id) });
    } catch (e) {
      $('histEvents').innerHTML = '<p class="err">No se pudo cargar el historial: ' + esc(e.message) + '</p>';
    }
  }

  async function search() {
    const q = $('q').value.trim();
    if (q.length < 3) { $('tblSearch').innerHTML = '<p class="muted">Escribe al menos 3 caracteres.</p>'; return; }
    $('tblSearch').innerHTML = '<p class="muted">Buscando…</p>';
    try {
      const r = await authFetch('/api/dashboard/shipments?q=' + encodeURIComponent(q));
      const body = await r.json();
      if (!r.ok || !body.success) throw new Error(body.message || 'HTTP ' + r.status);
      $('tblSearch').innerHTML = table(shipCols, body.data, { name: 'busqueda' });
    } catch (e) {
      $('tblSearch').innerHTML = '<p class="err">' + esc(e.message) + '</p>';
    }
  }

  function params() {
    const p = new URLSearchParams();
    const preset = $('preset').value;
    if (preset === 'custom') {
      if ($('from').value) p.set('from', $('from').value);
      if ($('to').value) p.set('to', $('to').value);
    } else {
      p.set('days', preset);
    }
    p.set('stuckDays', $('stuckDays').value || '5');
    p.set('slaDays', $('slaDays').value || '5');
    return p;
  }

  async function load() {
    $('error').textContent = '';
    $('apply').loading = true;
    try {
      const r = await authFetch('/api/dashboard/metrics?' + params());
      const body = await r.json();
      if (!r.ok || !body.success) throw new Error(body.message || 'HTTP ' + r.status);
      render(body.data);
    } catch (e) {
      $('error').textContent = 'No se pudieron cargar las métricas: ' + e.message;
    } finally {
      $('apply').loading = false;
    }
  }

  let lastRange = null;

  function render(d) {
    const s = d.summary;
    lastRange = d.range;
    $('rangeInfo').textContent = 'Periodo: ' + date(d.range.from) + ' – ' + date(d.range.to) + ' (hora Colombia). Pedidos por fecha de creación; envíos por fecha de creación de la guía.';

    $('kpis').innerHTML = [
      kpi('Pedidos', num(s.orders), num(s.pickup) + ' recogida en tienda'),
      kpi('Ventas', s.sales === null ? '—' : compactMoney(s.sales), 'Ticket ' + (s.avgTicket === null ? '—' : cf.format(s.avgTicket)), '', s.sales === null ? '' : cf.format(s.sales)),
      kpi('Facturados', pctf(s.invoicedRate), num(s.invoiced) + ' sí · ' + num(s.notInvoiced) + ' no', s.invoicedRate !== null && s.invoicedRate < 80 ? 'warn' : ''),
      kpi('Envíos', num(s.shipments), num(s.delivered) + ' entregados'),
      kpi('Entregados', pctf(s.deliveredRate)),
      kpi('Entrega promedio', days(s.avgDeliveryDays)),
      kpi('Dentro de SLA', pctf(s.slaRate), '≤ ' + d.range.slaDays + ' días', s.slaRate !== null && s.slaRate < 80 ? 'warn' : ''),
      kpi('Novedades abiertas', num(s.noveltyOpen), '', s.noveltyOpen ? 'warn' : ''),
      kpi('Atascados', num(s.stuck), '> ' + d.range.stuckDays + ' días sin movimiento', s.stuck ? 'crit' : ''),
    ].join('');

    // Facturación
    chart('chInvoice', { type: 'doughnut', data: { labels: ['Facturados', 'Sin facturar'], datasets: [{ data: [s.invoiced, s.notInvoiced], backgroundColor: [cssVar('--p-success'), cssVar('--p-secondary')] }] } });
    const daily = d.invoices.daily;
    chart('chDaily', { type: 'line', data: { labels: daily.map((x) => x.day), datasets: [
      { label: 'Pedidos', data: daily.map((x) => x.orders), borderColor: cssVar('--p-accent'), tension: 0.3 },
      { label: 'Facturados', data: daily.map((x) => x.invoiced), borderColor: cssVar('--p-success'), tension: 0.3 },
    ] }, options: { scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } });
    $('tblChannel').innerHTML = table([
      { label: 'Canal', value: (r) => r.channel === 'omnicanalidad' ? 'Omnicanalidad' : 'Pedidos online' },
      { label: 'Pedidos', num: true, value: (r) => num(r.orders) },
      { label: 'Facturados', num: true, value: (r) => num(r.invoiced) },
      { label: 'Sin facturar', num: true, value: (r) => num(r.notInvoiced) },
    ], d.invoices.byChannel, { name: 'facturacion-canal', noExport: true });

    // Estados
    const statusChart = (id, map) => chart(id, { type: 'bar', data: { labels: STATUS, datasets: [{ label: 'Guías', data: STATUS.map((k) => map[k] || 0), backgroundColor: STATUS.map((k) => STATUS_COLORS[k]) }] }, options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } });
    statusChart('chStatus', d.shipmentsByStatus);
    statusChart('chStatusNow', d.shipmentsByStatusNow);

    // Transportadoras
    const c = d.carriers;
    chart('chCarrierShip', { type: 'bar', data: { labels: c.map((x) => x.carrier), datasets: [
      { label: 'Entregados', data: c.map((x) => x.delivered), backgroundColor: cssVar('--p-success') },
      { label: 'En curso', data: c.map((x) => x.inProgress), backgroundColor: cssVar('--p-accent') },
      { label: 'Novedad', data: c.map((x) => x.noveltyNow), backgroundColor: cssVar('--p-secondary') },
    ] }, options: { indexAxis: 'y', scales: { x: { stacked: true, ticks: { precision: 0 } }, y: { stacked: true } } } });
    chart('chCarrierDays', { type: 'bar', data: { labels: c.map((x) => x.carrier), datasets: [{ label: 'Días promedio de entrega', data: c.map((x) => x.avgDeliveryDays), backgroundColor: cssVar('--p-info-2') }] }, options: { indexAxis: 'y' } });
    $('tblCarriers').innerHTML = table([
      { label: 'Transportadora', value: (r) => r.carrier },
      { label: 'Envíos', num: true, value: (r) => num(r.shipments) },
      { label: 'Entregados', num: true, value: (r) => num(r.delivered) },
      { label: 'En curso', num: true, value: (r) => num(r.inProgress) },
      { label: 'En novedad', num: true, value: (r) => num(r.noveltyNow) },
      { label: '% con novedad', num: true, value: (r) => pctf(r.noveltyRate) },
      { label: 'Días prom.', num: true, value: (r) => days(r.avgDeliveryDays) },
      { label: 'Mín', num: true, value: (r) => days(r.minDeliveryDays) },
      { label: 'Máx', num: true, value: (r) => days(r.maxDeliveryDays) },
      { label: '% en SLA', num: true, value: (r) => pctf(r.slaRate) },
    ], c, { name: 'transportadoras', noExport: true });

    // Novedades
    const n = d.novelty;
    $('kpisNovelty').innerHTML = [
      kpi('Abiertas ahora', num(n.open), '', n.open ? 'warn' : ''),
      kpi('Resueltas (periodo)', num(n.resolved), num(n.resolvedToDelivered) + ' terminaron entregadas'),
      kpi('Tiempo prom. de resolución', hours(n.avgResolutionHours)),
    ].join('');
    $('tblReasons').innerHTML = table([
      { label: 'Motivo (transportadora)', value: (r) => r.reason },
      { label: 'Veces', num: true, value: (r) => num(r.count) },
    ], n.reasons, { name: 'motivos-novedad', noExport: true });
    chart('chNoveltyRate', { type: 'bar', data: { labels: c.map((x) => x.carrier), datasets: [{ label: '% envíos con novedad', data: c.map((x) => x.noveltyRate), backgroundColor: cssVar('--p-secondary') }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } } } });
    $('tblNovelty').innerHTML = table(shipCols, n.list, { name: 'novedades', full: 'novelty' });

    // Atascados
    $('stuckInfo').textContent = num(d.stuck.total) + ' guías en Enviado, En camino o Novedad sin movimiento hace más de ' + d.stuck.days + ' días (50 más antiguas).';
    chart('chStuck', { type: 'bar', data: { labels: d.stuck.byCarrier.map((x) => x.carrier), datasets: [{ label: 'Atascados', data: d.stuck.byCarrier.map((x) => x.count), backgroundColor: cssVar('--p-critical') }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } } } });
    $('tblStuck').innerHTML = table(shipCols, d.stuck.list, { name: 'atascados', full: 'stuck' });

    // Tiempos internos
    const it = d.internalTimes;
    $('kpisInternal').innerHTML = [
      kpi('Pago → factura', hours(it.avgPayToInvoiceHours), num(it.payToInvoiceSample) + ' pedidos medidos'),
      kpi('Factura → despacho', hours(it.avgInvoiceToShipHours), num(it.invoiceToShipSample) + ' pedidos medidos'),
    ].join('');

    // WhatsApp
    const w = d.whatsapp;
    const ar = w.autoReplies || {};
    $('kpisWa').innerHTML = [
      kpi('Enviadas', num(w.totals.sent || 0)),
      kpi('Pendientes', num((w.totals.pending || 0) + (w.totals.sending || 0))),
      kpi('Fallidas', num(w.totals.failed || 0), '', w.totals.failed ? 'crit' : ''),
      kpi('Expiradas / omitidas', num((w.totals.expired || 0) + (w.totals.skipped || 0))),
      kpi('Respuestas automáticas', num(ar.sent || 0), num(ar.failed || 0) + ' fallidas · ' + num(ar.skipped || 0) + ' omitidas'),
    ].join('');
    $('tblWa').innerHTML = table([
      { label: 'Mensaje', value: (r) => TRIGGERS[r.trigger] || r.trigger },
      { label: 'Enviadas', num: true, value: (r) => num(r.sent || 0) },
      { label: 'Pendientes', num: true, value: (r) => num((r.pending || 0) + (r.sending || 0)) },
      { label: 'Fallidas', num: true, value: (r) => num(r.failed || 0) },
      { label: 'Omitidas', num: true, value: (r) => num(r.skipped || 0) },
      { label: 'Expiradas', num: true, value: (r) => num(r.expired || 0) },
    ], w.byTrigger, { name: 'whatsapp', noExport: true });

    // Destinos
    const ct = d.destinations.cities;
    chart('chCities', { type: 'bar', data: { labels: ct.map((x) => x.city + (x.province ? ' (' + x.province + ')' : '')), datasets: [{ label: 'Pedidos con envío por ciudad', data: ct.map((x) => x.orders), backgroundColor: cssVar('--p-accent') }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } } } });
    $('tblCities').innerHTML = table([
      { label: 'Ciudad', value: (r) => r.city },
      { label: 'Departamento', value: (r) => r.province },
      { label: 'Pedidos', num: true, value: (r) => num(r.orders) },
    ], ct, { name: 'ciudades', noExport: true });
  }

  $('preset').addEventListener('change', () => {
    const custom = $('preset').value === 'custom';
    $('from').disabled = !custom;
    $('to').disabled = !custom;
  });
  $('apply').addEventListener('click', load);
  $('searchBtn').addEventListener('click', search);
  $('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
  $('foot').textContent = '© ' + new Date().getFullYear() + ' Cristian Londoño';
  const ymd = (v) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(v));
  $('billingOpen').addEventListener('click', () => {
    const rg = lastRange;
    if (rg) { $('bFrom').value = ymd(rg.from); $('bTo').value = ymd(rg.to); }
    $('bError').textContent = '';
    $('billingDlg').showModal();
  });
  $('billingClose').addEventListener('click', () => $('billingDlg').close());
  $('billingCancel').addEventListener('click', () => $('billingDlg').close());
  $('billingGo').addEventListener('click', async () => {
    const from = $('bFrom').value;
    const to = $('bTo').value;
    if (!from || !to) { $('bError').textContent = 'Selecciona las fechas.'; return; }
    if (from > to) { $('bError').textContent = 'La fecha inicial debe ser anterior o igual a la final.'; return; }
    if ((new Date(to) - new Date(from)) / 86400000 > 366) { $('bError').textContent = 'El rango máximo es 366 días.'; return; }
    $('bError').textContent = '';
    const qs = new URLSearchParams({ from: from, to: to, channel: $('bChannel').value, invoice: $('bInvoice').value }).toString();
    const ok = await exportRemote('billing', $('billingGo'), qs);
    if (ok) $('billingDlg').close();
  });
  $('histClose').addEventListener('click', () => $('hist').close());
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-csv],[data-export],[data-hist]');
    if (!t) return;
    if (t.dataset.csv) exportLocal(t.dataset.csv);
    else if (t.dataset.export) exportRemote(t.dataset.export, t);
    else if (t.dataset.hist) openHistory(t.dataset.hist);
  });
  load();
})();
</script>
</body>
</html>`;
}
