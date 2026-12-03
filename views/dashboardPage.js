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
  body { margin: 0; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; }
  .kpi { background: var(--p-color-bg-surface, #fff); border: 1px solid #e3e3e3; border-radius: 12px; padding: 12px 14px; }
  .kpi .label { font-size: 12px; color: #616161; }
  .kpi .value { font-size: 22px; font-weight: 650; margin-top: 4px; }
  .kpi .hint { font-size: 11px; color: #8a8a8a; margin-top: 2px; }
  .kpi.warn .value { color: #b98900; }
  .kpi.crit .value { color: #c70a24; }
  .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px; }
  .chart { position: relative; height: 260px; }
  table.t { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.t th, table.t td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #ebebeb; white-space: nowrap; }
  table.t th { font-weight: 600; color: #4a4a4a; background: #f7f7f7; position: sticky; top: 0; }
  table.t td.num, table.t th.num { text-align: right; }
  .scroll { max-height: 380px; overflow: auto; }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; }
  .filters label { display: flex; flex-direction: column; font-size: 12px; color: #616161; gap: 4px; }
  .filters input, .filters select { font: inherit; padding: 6px 8px; border: 1px solid #c9c9c9; border-radius: 8px; }
  .muted { color: #8a8a8a; font-size: 12px; }
  .err { color: #c70a24; }
  a { color: #005bd3; }
</style>
</head>
<body>
<s-page heading="Panel de envíos y pedidos">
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
      <div class="chart"><canvas id="chProvinces"></canvas></div>
      <div id="tblCities"></div>
    </div>
  </s-section>
</s-page>

<script>
(function () {
  const $ = (id) => document.getElementById(id);
  const nf = new Intl.NumberFormat('es-CO');
  const cf = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });
  const df = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeZone: 'America/Bogota' });
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const num = (v) => (v === null || v === undefined ? '—' : nf.format(v));
  const pctf = (v) => (v === null || v === undefined ? '—' : nf.format(v) + ' %');
  const days = (v) => (v === null || v === undefined ? '—' : nf.format(v) + ' d');
  const hours = (v) => (v === null || v === undefined ? '—' : v >= 48 ? nf.format(+(v / 24).toFixed(1)) + ' d' : nf.format(v) + ' h');
  const date = (v) => (v ? df.format(new Date(v)) : '—');
  const STATUS = ['Preparando', 'Enviado', 'En camino', 'Novedad', 'Entregado'];
  const STATUS_COLORS = { Preparando: '#8a8a8a', Enviado: '#4b8fe2', 'En camino': '#2c6ecb', Novedad: '#e0a100', Entregado: '#29845a' };
  const TRIGGERS = { paid: 'Pagado', invoice: 'Facturado', shipped: 'Enviado', in_transit: 'En camino', novelty: 'Novedad', novelty_resolved: 'Novedad resuelta', delivered: 'Entregado' };
  const charts = {};

  function chart(id, config) {
    if (charts[id]) charts[id].destroy();
    config.options = Object.assign({ responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }, config.options || {});
    charts[id] = new Chart($(id), config);
  }

  function kpi(label, value, hint, tone) {
    return '<div class="kpi ' + (tone || '') + '"><div class="label">' + esc(label) + '</div><div class="value">' + esc(value) + '</div>' + (hint ? '<div class="hint">' + esc(hint) + '</div>' : '') + '</div>';
  }

  function table(cols, rows) {
    if (!rows.length) return '<p class="muted">Sin datos.</p>';
    const head = cols.map((c) => '<th class="' + (c.num ? 'num' : '') + '">' + esc(c.label) + '</th>').join('');
    const body = rows.map((r) => '<tr>' + cols.map((c) => '<td class="' + (c.num ? 'num' : '') + '">' + (c.html ? c.html(r) : esc(c.value(r))) + '</td>').join('') + '</tr>').join('');
    return '<table class="t"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  const orderLink = (r) => '<a href="shopify://admin/orders/' + encodeURIComponent(r.orderId) + '" target="_top">' + esc(r.orderNumber || r.orderId) + '</a>';
  const guideLink = (r) => r.trackingUrl ? '<a href="' + esc(r.trackingUrl) + '" target="_blank" rel="noopener">' + esc(r.trackingNumber) + '</a>' : esc(r.trackingNumber);
  const shipCols = [
    { label: 'Pedido', html: orderLink },
    { label: 'Cliente', value: (r) => r.customer },
    { label: 'Ciudad', value: (r) => r.city },
    { label: 'Transportadora', value: (r) => r.carrier },
    { label: 'Guía', html: guideLink },
    { label: 'Estado', value: (r) => r.status },
    { label: 'Detalle', value: (r) => r.estadoOriginal },
    { label: 'Creado', value: (r) => date(r.fulfillmentCreatedAt) },
    { label: 'Últ. movimiento', value: (r) => date(r.lastCarrierUpdateAt) },
  ];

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
      const token = await shopify.idToken();
      const r = await fetch('/api/dashboard/metrics?' + params(), { headers: { Authorization: 'Bearer ' + token } });
      const body = await r.json();
      if (!r.ok || !body.success) throw new Error(body.message || 'HTTP ' + r.status);
      render(body.data);
    } catch (e) {
      $('error').textContent = 'No se pudieron cargar las métricas: ' + e.message;
    } finally {
      $('apply').loading = false;
    }
  }

  function render(d) {
    const s = d.summary;
    $('rangeInfo').textContent = 'Periodo: ' + date(d.range.from) + ' – ' + date(d.range.to) + ' (hora Colombia). Pedidos por fecha de creación; envíos por fecha de creación de la guía.';

    $('kpis').innerHTML = [
      kpi('Pedidos', num(s.orders), num(s.pickup) + ' recogida en tienda'),
      kpi('Ventas', s.sales === null ? '—' : cf.format(s.sales), 'Ticket ' + (s.avgTicket === null ? '—' : cf.format(s.avgTicket))),
      kpi('Facturados', pctf(s.invoicedRate), num(s.invoiced) + ' sí · ' + num(s.notInvoiced) + ' no', s.invoicedRate !== null && s.invoicedRate < 80 ? 'warn' : ''),
      kpi('Envíos', num(s.shipments), num(s.delivered) + ' entregados'),
      kpi('Entregados', pctf(s.deliveredRate)),
      kpi('Entrega promedio', days(s.avgDeliveryDays)),
      kpi('Dentro de SLA', pctf(s.slaRate), '≤ ' + d.range.slaDays + ' días', s.slaRate !== null && s.slaRate < 80 ? 'warn' : ''),
      kpi('Novedades abiertas', num(s.noveltyOpen), '', s.noveltyOpen ? 'warn' : ''),
      kpi('Atascados', num(s.stuck), '> ' + d.range.stuckDays + ' días sin movimiento', s.stuck ? 'crit' : ''),
    ].join('');

    // Facturación
    chart('chInvoice', { type: 'doughnut', data: { labels: ['Facturados', 'Sin facturar'], datasets: [{ data: [s.invoiced, s.notInvoiced], backgroundColor: ['#29845a', '#e0a100'] }] } });
    const daily = d.invoices.daily;
    chart('chDaily', { type: 'line', data: { labels: daily.map((x) => x.day), datasets: [
      { label: 'Pedidos', data: daily.map((x) => x.orders), borderColor: '#2c6ecb', tension: 0.3 },
      { label: 'Facturados', data: daily.map((x) => x.invoiced), borderColor: '#29845a', tension: 0.3 },
    ] }, options: { scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } });
    $('tblChannel').innerHTML = table([
      { label: 'Canal', value: (r) => r.channel === 'omnicanalidad' ? 'Omnicanalidad' : 'Pedidos online' },
      { label: 'Pedidos', num: true, value: (r) => num(r.orders) },
      { label: 'Facturados', num: true, value: (r) => num(r.invoiced) },
      { label: 'Sin facturar', num: true, value: (r) => num(r.notInvoiced) },
    ], d.invoices.byChannel);

    // Estados
    const statusChart = (id, map) => chart(id, { type: 'bar', data: { labels: STATUS, datasets: [{ label: 'Guías', data: STATUS.map((k) => map[k] || 0), backgroundColor: STATUS.map((k) => STATUS_COLORS[k]) }] }, options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } } });
    statusChart('chStatus', d.shipmentsByStatus);
    statusChart('chStatusNow', d.shipmentsByStatusNow);

    // Transportadoras
    const c = d.carriers;
    chart('chCarrierShip', { type: 'bar', data: { labels: c.map((x) => x.carrier), datasets: [
      { label: 'Entregados', data: c.map((x) => x.delivered), backgroundColor: '#29845a' },
      { label: 'En curso', data: c.map((x) => x.inProgress), backgroundColor: '#2c6ecb' },
      { label: 'Novedad', data: c.map((x) => x.noveltyNow), backgroundColor: '#e0a100' },
    ] }, options: { indexAxis: 'y', scales: { x: { stacked: true, ticks: { precision: 0 } }, y: { stacked: true } } } });
    chart('chCarrierDays', { type: 'bar', data: { labels: c.map((x) => x.carrier), datasets: [{ label: 'Días promedio de entrega', data: c.map((x) => x.avgDeliveryDays), backgroundColor: '#4b8fe2' }] }, options: { indexAxis: 'y' } });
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
    ], c);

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
    ], n.reasons);
    chart('chNoveltyRate', { type: 'bar', data: { labels: c.map((x) => x.carrier), datasets: [{ label: '% envíos con novedad', data: c.map((x) => x.noveltyRate), backgroundColor: '#e0a100' }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } } } });
    $('tblNovelty').innerHTML = table(shipCols, n.list);

    // Atascados
    $('stuckInfo').textContent = num(d.stuck.total) + ' guías en Enviado, En camino o Novedad sin movimiento hace más de ' + d.stuck.days + ' días (50 más antiguas).';
    chart('chStuck', { type: 'bar', data: { labels: d.stuck.byCarrier.map((x) => x.carrier), datasets: [{ label: 'Atascados', data: d.stuck.byCarrier.map((x) => x.count), backgroundColor: '#c70a24' }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } } } });
    $('tblStuck').innerHTML = table(shipCols, d.stuck.list);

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
    ], w.byTrigger);

    // Destinos
    const pv = d.destinations.provinces;
    chart('chProvinces', { type: 'bar', data: { labels: pv.map((x) => x.province), datasets: [{ label: 'Pedidos con envío', data: pv.map((x) => x.orders), backgroundColor: '#2c6ecb' }] }, options: { indexAxis: 'y', plugins: { legend: { display: false } } } });
    $('tblCities').innerHTML = table([
      { label: 'Ciudad', value: (r) => r.city },
      { label: 'Departamento', value: (r) => r.province },
      { label: 'Pedidos', num: true, value: (r) => num(r.orders) },
    ], d.destinations.cities);
  }

  $('preset').addEventListener('change', () => {
    const custom = $('preset').value === 'custom';
    $('from').disabled = !custom;
    $('to').disabled = !custom;
  });
  $('apply').addEventListener('click', load);
  load();
})();
</script>
</body>
</html>`;
}
