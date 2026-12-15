import { getSharedBrowser } from '../utils/browser.js';
import { INTERRAPIDISIMO_URL_BASE } from '../config/constants.js';
import { consultarGuia17track } from './track17.js';

export const INTER_17TRACK_CODE = 100491;

// Quita tildes y pasa a minúsculas.
function limpiar(texto) {
    return String(texto || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();
}

// Salidas válidas: 'Enviado', 'En camino', 'Entregado', 'Novedad'.
export function normalizarEstado(texto) {
    const e = limpiar(texto);
    if (!e) return 'En camino';
    if (['devol', 'novedad', 'no pudimos', 'no entreg', 'intento', 'rechaz', 'siniestr'].some((k) => e.includes(k))) {
        return 'Novedad';
    }
    if (e.includes('entregamos') || e.includes('entregado')) return 'Entregado';
    if (e.includes('recibimos')) return 'Enviado';
    return 'En camino';
}

// Fechas sin zona horaria: se asume Colombia (-05:00). Devuelve ISO UTC o null.
export function parseInterDate(s) {
    if (!s || typeof s !== 'string') return null;
    const txt = s.trim();
    let y, mo, d, h = '00', mi = '00', se = '00';
    let m = txt.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) {
        [, y, mo, d] = m;
        if (m[4]) { h = m[4]; mi = m[5]; se = m[6] || '00'; }
    } else {
        m = txt.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
        if (!m) return null;
        mo = m[1].padStart(2, '0');
        d = m[2].padStart(2, '0');
        y = m[3];
        if (m[4]) { h = m[4].padStart(2, '0'); mi = m[5]; se = m[6] || '00'; }
    }
    const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${se}-05:00`);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// Respaldo: la línea de tiempo visible en la página (nombre, dd/mm/yyyy, h:mm a. m.) se
// convierte al formato de ObtenerEstadoTracking.
export function parseTimelineTexto(texto) {
    const lineas = String(texto || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tracking = [];
    for (let i = 1; i + 1 < lineas.length; i++) {
        const f = lineas[i].match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        const h = lineas[i + 1].match(/^(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?$/i);
        if (!f || !h) continue;
        let hh = Number(h[1]) % 12;
        if (h[3].toLowerCase() === 'p') hh += 12;
        tracking.push({
            etapa: tracking.length + 1,
            nombreEtapa: lineas[i - 1],
            fechaEtapa: `${f[2].padStart(2, '0')}/${f[1].padStart(2, '0')}/${f[3]} ${String(hh).padStart(2, '0')}:${h[2]}:00`,
        });
    }
    return tracking.length ? { resultado: { tracking } } : null;
}

// Combina la guía (ResultadoConsulta) con las etapas (ObtenerEstadoTracking, opcional).
export function parseInterResult(guiaData, trackingData) {
    if (!guiaData) return null;
    const estadoOriginal = String(guiaData.estadoGuia || '').trim();
    const estadoActual = normalizarEstado(estadoOriginal);

    const etapas = Array.isArray(trackingData?.resultado?.tracking)
        ? trackingData.resultado.tracking
        : Array.isArray(trackingData?.tracking)
            ? trackingData.tracking
            : [];
    const ordenadas = etapas
        .map((e) => ({ nombre: e?.nombreEtapa, fecha: parseInterDate(e?.fechaEtapa), etapa: Number(e?.etapa) || 0 }))
        .filter((e) => e.fecha)
        .sort((a, b) => a.etapa - b.etapa);

    const ultima = ordenadas[ordenadas.length - 1];
    const fechaActualizacion = ultima ? ultima.fecha : null;

    let fechaEntrega = null;
    if (estadoActual === 'Entregado') {
        const entregadas = ordenadas.filter((e) => normalizarEstado(e.nombre) === 'Entregado');
        fechaEntrega = entregadas.length ? entregadas[entregadas.length - 1].fecha : fechaActualizacion;
    }

    return {
        estadoActual,
        estadoOriginal,
        fechaActualizacion,
        fechaEnvio: parseInterDate(guiaData.fechaCreacion),
        fechaEntrega,
    };
}

export async function consultarGuiaInterDirecto(guia) {
    let context = null;

    try {
        const browser = await getSharedBrowser();
        context = await browser.createBrowserContext();

        const page = await context.newPage();
        await page.setUserAgent(
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        );

        // Captura no bloqueante del tracking por etapas (solo llega para la guía seleccionada).
        let trackingData = null;
        let trackingResolve;
        const trackingListo = new Promise((resolve) => { trackingResolve = resolve; });
        page.on('response', async (r) => {
            if (!/EstadoTracking\/ObtenerEstadoTracking/.test(r.url())) return;
            try {
                trackingData = await r.json();
            } catch { /* sin cuerpo JSON: se ignora */ }
            trackingResolve();
        });

        const resultadoPromise = page.waitForResponse(
            (r) => /ResultadoConsulta\/ConsultarGuias/.test(r.url()) && r.request().method() === 'POST',
            { timeout: 30000 },
        );
        // Evita unhandledRejection si goto falla antes de await.
        resultadoPromise.catch(() => {});

        await page.goto(INTERRAPIDISIMO_URL_BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });

        // El campo de texto de la guía (el ALTCHA lo resuelve la propia página).
        const input = await page.waitForSelector('input[type="text"], input:not([type])', {
            visible: true,
            timeout: 15000,
        });
        await input.click();
        await input.type(String(guia), { delay: 30 });
        await page.keyboard.press('Enter');

        const respuesta = await resultadoPromise;
        const json = await respuesta.json();
        const guias = json?.resultado?.guias;
        if (!Array.isArray(guias) || !guias.length) {
            console.warn(`[InterRapidisimo] Sin resultados para la guía ${guia}`);
            return null;
        }
        const guiaData = guias.find((g) => String(g.numeroGuia) === String(guia)) || guias[0];

        // Espera breve (no obligatoria) al tracking por etapas.
        await Promise.race([trackingListo, new Promise((resolve) => setTimeout(resolve, 4000))]);

        // Sin la llamada de etapas: lee la línea de tiempo del DOM (solo con una guía en la consulta).
        if (!trackingData && guias.length === 1) {
            await page.waitForFunction(() => /Recibimos tu env/i.test(document.body.innerText), { timeout: 4000 }).catch(() => {});
            const texto = await page.evaluate(() => document.body.innerText).catch(() => '');
            trackingData = parseTimelineTexto(texto);
        }

        return parseInterResult(guiaData, trackingData);
    } catch (error) {
        console.error(`Error consulting Inter Rapidisimo guide ${guia}:`, error.message);
        return null;
    } finally {
        if (context) {
            await context.close().catch(() => {});
        }
    }
}

export async function consultarGuiaInterRapidisimo(guia, { env = process.env, directo = consultarGuiaInterDirecto, ...opts } = {}) {
    const r = await consultarGuia17track(guia, { ...opts, carrierCode: INTER_17TRACK_CODE, tag: 'Inter', deadlineMs: 18000 });
    if (r || env.VERCEL === '1') return r;
    // Respaldo local: sitio oficial con ALTCHA (bloquea IPs de Vercel)
    return directo(guia);
}
