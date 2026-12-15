// Utilidades para interpretar fechas de transportadoras colombianas.
// Formato local: dd/mm/yyyy (NUNCA mm/dd), hora de Colombia (UTC-5, sin horario de verano).
export const CARRIER_TZ_OFFSET = '-05:00'; // Colombia, sin horario de verano

const pad = (n, len = 2) => String(n).padStart(len, '0');
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

function buildDate(y, mo, d, h, mi, s) {
    if (mo < 1 || mo > 12) return null;
    if (d < 1 || d > daysInMonth(y, mo)) return null;
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || s < 0 || s > 59) return null;
    const date = new Date(`${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}${CARRIER_TZ_OFFSET}`);
    return Number.isNaN(date.getTime()) ? null : date;
}

const DMY_RE = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?\s?m\.?)?)?$/i;
// yyyy-mm-dd o yyyy/mm/dd, hora opcional (1-2 dígitos) y am/pm opcional; hora local Colombia (-05:00)
const ISO_NO_TZ_RE = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([ap]\.?\s?m\.?)?)?$/i;
const DMY_PREFIX_RE = /^\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}/;

function warnNull(raw) {
    console.warn(`[carrierDate] Fecha no reconocida: ${JSON.stringify(raw)}`);
    return null;
}

function fromParts(y, mo, d, h, mi, s, ampm) {
    let hour = h !== undefined ? Number(h) : 0;
    if (ampm) {
        // 12h am/pm
        if (hour < 1 || hour > 12) return null;
        hour = (hour % 12) + (ampm.toLowerCase().startsWith('p') ? 12 : 0);
    }
    return buildDate(Number(y), Number(mo), Number(d), hour, mi !== undefined ? Number(mi) : 0, s !== undefined ? Number(s) : 0);
}

export function parseCarrierDate(value) {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number') {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    if (typeof value !== 'string') return null;

    const str = value.trim().replace(/\s+/g, ' ');
    if (!str) return null;

    // dd/mm/yyyy: solo el parser DMY, nunca new Date (leería mm/dd)
    if (DMY_PREFIX_RE.test(str)) {
        const m = DMY_RE.exec(str);
        if (!m) return warnNull(value);
        const r = fromParts(m[3], m[2], m[1], m[4], m[5], m[6], m[7]);
        return r ?? warnNull(value);
    }

    const m = ISO_NO_TZ_RE.exec(str);
    if (m) {
        const r = fromParts(m[1], m[2], m[3], m[4], m[5], m[6], m[7]);
        return r ?? warnNull(value);
    }

    // Otros formatos (nombres de mes, zona explícita, etc.): comportamiento previo
    const d = new Date(str);
    return Number.isNaN(d.getTime()) ? warnNull(value) : d;
}

// Repara fechas guardadas mal: `stored` salió de new Date('dd/mm/yyyy[ HH:mm]'), que lee mm/dd,
// así que su mes UTC = día real y su día UTC = mes real. Solo se intercambian mes y día (componentes UTC);
// la hora del instante se conserva tal cual (hay orígenes mixtos: servidor UTC o máquina -05:00).
// Excepción: 00:00:00.000 UTC exacto (fecha sin hora parseada en servidor UTC) -> medianoche Colombia (05:00Z).
// Cota superior: momento en que se escribió el dato (writtenAt = updatedAt del doc) o `now`, + 1 día.
// Una fecha de transportadora no puede ser posterior a cuando se guardó.
export function repairSwappedDate(stored, createdAt, now = new Date(), writtenAt = null) {
    if (!stored || !createdAt) return null;
    const m = stored.getUTCMonth() + 1;
    const d = stored.getUTCDate();
    if (d > 12) return null; // no puede estar invertida

    const year = stored.getUTCFullYear();
    if (m > daysInMonth(year, d)) return null;
    const dateOnly = stored.getTime() % (24 * 60 * 60 * 1000) === 0;
    const candidate = dateOnly
        ? buildDate(year, d, m, 0, 0, 0)
        : new Date(Date.UTC(year, d - 1, m, stored.getUTCHours(), stored.getUTCMinutes(), stored.getUTCSeconds(), stored.getUTCMilliseconds()));
    if (!candidate || Number.isNaN(candidate.getTime())) return null;

    const DAY = 24 * 60 * 60 * 1000;
    const written = writtenAt instanceof Date && !Number.isNaN(writtenAt.getTime()) ? writtenAt : now;
    const upper = new Date(written.getTime() + DAY);
    const wrong = stored < new Date(createdAt.getTime() - DAY) || stored > upper;
    const plausible = candidate >= new Date(createdAt.getTime() - 2 * DAY) && candidate <= upper;
    return wrong && plausible ? candidate : null;
}
