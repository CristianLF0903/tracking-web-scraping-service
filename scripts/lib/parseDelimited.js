import fs from 'fs';

/**
 * Parsea un archivo CSV o TSV respetando comillas dobles RFC-4180 y saltos de línea internos.
 */
export function parseDelimitedFile(filePath, delimiter = null) {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const firstLine = raw.split(/\r?\n/, 1)[0] || '';
    const sep = delimiter || (firstLine.includes('\t') ? '\t' : ',');

    const rows = [];
    let currentRow = [];
    let currentField = '';
    let inQuotes = false;

    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        const next = raw[i + 1];

        if (ch === '"') {
            if (inQuotes && next === '"') {
                currentField += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === sep && !inQuotes) {
            currentRow.push(currentField);
            currentField = '';
        } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
            if (ch === '\r' && next === '\n') i++;
            currentRow.push(currentField);
            if (currentRow.some((cell) => cell.trim() !== '')) {
                rows.push(currentRow);
            }
            currentRow = [];
            currentField = '';
        } else {
            currentField += ch;
        }
    }

    if (currentField.length > 0 || currentRow.length > 0) {
        currentRow.push(currentField);
        if (currentRow.some((cell) => cell.trim() !== '')) {
            rows.push(currentRow);
        }
    }

    if (rows.length === 0) return [];

    const headers = rows[0].map((h) => h.trim());
    const records = [];

    for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const obj = {};
        for (let c = 0; c < headers.length; c++) {
            obj[headers[c]] = (row[c] ?? '').trim();
        }
        records.push(obj);
    }

    return records;
}

/**
 * Parsea el campo JSON de productos (maneja comillas doblemente escapadas de Google Sheets).
 */
export function parseProductsJson(raw) {
    if (!raw) return [];
    let str = String(raw).trim();
    if (!str) return [];

    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const parsed = JSON.parse(str);
            if (Array.isArray(parsed)) {
                return parsed.map((p) => ({
                    productId: String(p?.product_id ?? p?.productId ?? ''),
                    variantId: String(p?.variant_id ?? p?.variantId ?? ''),
                    name: String(p?.name ?? ''),
                    sku: String(p?.sku ?? ''),
                    barcode: String(p?.barcode ?? ''),
                    vendor: String(p?.vendor ?? ''),
                    quantity: Number(p?.quantity ?? 0),
                    urlImg: String(p?.url_img ?? p?.urlImg ?? ''),
                }));
            }
            if (typeof parsed === 'string') {
                str = parsed;
                continue;
            }
            return [];
        } catch {
            // Intentar desescapar comillas tipo \" cuando viene doble-serializado
            str = str.replace(/^"|"$/g, '').replace(/\\"/g, '"');
        }
    }
    return [];
}

export function parseFlexibleDate(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    if (!s) return null;

    const ddmmyyyy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (ddmmyyyy) {
        const [, dd, mm, yyyy] = ddmmyyyy;
        const d = new Date(`${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T00:00:00-05:00`);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
}
