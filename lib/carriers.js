export const CARRIERS = {
    'coordinadora.com': 'Coordinadora',
    'servientrega.com': 'Servientrega',
    'envia.co': 'Envia',
    'interrapidisimo.com': 'Inter Rapidísimo',
    'solexapp.exxe.com.co': 'Solexapp',
    'rapidoochoa.tmsolutions.com.co': 'Rapido Ochoa',
    'servicioserp.com': 'Veloenvios',
    'tcc.com.co': 'TCC',
    'hacebcasamatriz.dispatchtrack.com': 'Haceb',
    'aldialogistica.com': 'Aldia',
    'transcargamundial.co': 'Transcarga',
};

export function extractDomain(url) {
    if (!url) return '';
    try {
        let clean = String(url).trim();
        if (clean.includes('://')) {
            clean = clean.split('://')[1];
        }
        let domain = clean.split('/')[0].toLowerCase();
        if (domain.startsWith('www.')) {
            domain = domain.slice(4);
        }
        return domain;
    } catch {
        return '';
    }
}

export function getTrackingCompany(trackingUrl) {
    const domain = extractDomain(trackingUrl);
    if (!domain) return '';
    for (const [key, company] of Object.entries(CARRIERS)) {
        if (domain.includes(key)) {
            return company;
        }
    }
    return '';
}

export function normalizeName(str) {
    if (!str) return '';
    const trimmed = String(str).trim();
    if (!trimmed) return '';
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
}

export function toTitleCase(str) {
    if (!str) return '';
    return String(str)
        .trim()
        .toLowerCase()
        .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function normalizePhone(phone) {
    if (!phone) return '';
    let digits = String(phone).replace(/\D/g, '');
    if (digits.startsWith('57') && digits.length > 10) {
        digits = digits.slice(2);
    }
    return digits;
}

export function normalizeShopifyId(rawId) {
    if (rawId == null) return '';
    const str = String(rawId).trim();
    if (!str) return '';
    if (str.includes('/')) {
        return str.split('/').pop().trim();
    }
    return str;
}
