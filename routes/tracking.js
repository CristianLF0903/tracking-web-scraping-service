import { Router } from 'express';
import { consultarGuia } from '../services/servientrega.js';
import { consultarGuiaAldia } from '../services/aldia.js';
import { consultarGuiaSolex } from '../services/solex.js';
import { consultarGuiaCoordinadora } from '../services/coordinadora.js';
import { consultarGuiaEnvia } from '../services/envia.js';
import { consultarGuiaRapidoOchoa } from '../services/rapidoochoa.js';
import { consultarGuiaTCC } from '../services/tcc.js';
import { consultarGuiaVeloenvios } from '../services/veloenvios.js';
import { consultarGuiaTransprensa } from '../services/transprensa.js';
import { consultarGuiaHaceb } from '../services/haceb.js';
import { consultarGuiaMabe } from '../services/mabe.js';

const router = Router();

const TRANSPORTADORAS_VALIDAS = [
    'servientrega', 'aldia', 'solexapp', 'coordinadora', 'envia',
    'rapidoochoa', 'tcc', 'veloenvios', 'transprensa', 'haceb', 'mabe'
];

// ─── Helper: despachar consulta según transportadora ──────────────────────────
async function consultarPorTransportadora(guia, transportadora) {
    switch (transportadora) {
        case 'servientrega': return consultarGuia(guia);
        case 'aldia':        return consultarGuiaAldia(guia);
        case 'solexapp':     return consultarGuiaSolex(guia);
        case 'coordinadora': return consultarGuiaCoordinadora(guia);
        case 'envia':        return consultarGuiaEnvia(guia);
        case 'rapidoochoa':  return consultarGuiaRapidoOchoa(guia);
        case 'tcc':          return consultarGuiaTCC(guia);
        case 'veloenvios':   return consultarGuiaVeloenvios(guia);
        case 'transprensa':  return consultarGuiaTransprensa(guia);
        case 'haceb':        return consultarGuiaHaceb(guia);
        case 'mabe':         return consultarGuiaMabe(guia);
        default:             return null;
    }
}

// ─── Helper: Pool de concurrencia para procesamiento por lotes ─────────────────
async function runWithConcurrency(items, limit, workerFn) {
    const results = new Array(items.length);
    let index = 0;
    async function worker() {
        while (index < items.length) {
            const i = index++;
            results[i] = await workerFn(items[i]);
        }
    }
    const workerCount = Math.min(limit, items.length);
    const workers = Array.from({ length: workerCount }, () => worker());
    await Promise.all(workers);
    return results;
}

// ─── POST /api/tracking/batch ──────────────────────────────────────────────────
// Procesa un lote de guías de diferentes transportadoras.
router.post('/batch', async (req, res) => {
    const items = Array.isArray(req.body) ? req.body : req.body?.items;

    if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({
            success: false,
            message: 'Se requiere un arreglo "items" no vacío en el cuerpo de la petición.',
        });
    }

    if (items.length > 100) {
        return res.status(400).json({
            success: false,
            message: 'El número máximo de ítems por lote es 100.',
        });
    }

    const concurrency = Math.min(Math.max(parseInt(req.body?.concurrency, 10) || 3, 1), 10);

    const results = await runWithConcurrency(items, concurrency, async (item) => {
        const { guia, transportadora } = item || {};

        if (!guia || !transportadora) {
            return {
                guia: guia || null,
                transportadora: transportadora || null,
                success: false,
                error: 'Los campos "guia" y "transportadora" son requeridos.',
            };
        }

        const transportadoraNormalizada = String(transportadora).toLowerCase().trim();

        if (!TRANSPORTADORAS_VALIDAS.includes(transportadoraNormalizada)) {
            return {
                guia,
                transportadora: transportadoraNormalizada,
                success: false,
                error: `Transportadora inválida. Valores aceptados: ${TRANSPORTADORAS_VALIDAS.join(', ')}`,
            };
        }

        try {
            const infoGuia = await consultarPorTransportadora(guia, transportadoraNormalizada);

            if (!infoGuia) {
                return {
                    guia,
                    transportadora: transportadoraNormalizada,
                    success: false,
                    error: `No se encontró información para la guía ${guia} en ${transportadoraNormalizada}.`,
                };
            }

            return {
                guia,
                transportadora: transportadoraNormalizada,
                success: true,
                data: infoGuia,
            };
        } catch (error) {
            console.error(`Error procesando lote para guía ${guia} (${transportadoraNormalizada}):`, error.message);
            return {
                guia,
                transportadora: transportadoraNormalizada,
                success: false,
                error: error.message || 'Error al consultar la guía.',
            };
        }
    });

    const exitosos = results.filter((r) => r.success).length;

    return res.json({
        success: true,
        total: items.length,
        processed: results.length,
        successful: exitosos,
        failed: results.length - exitosos,
        results,
    });
});

// ─── GET /api/tracking/:guia/:transportadora ─────────────────────────────────
// Consulta una sola guía específica.
router.get('/:guia/:transportadora', async (req, res) => {
    const { guia, transportadora } = req.params;

    if (!TRANSPORTADORAS_VALIDAS.includes(transportadora)) {
        return res.status(400).json({
            success: false,
            message: `Transportadora inválida. Valores aceptados: ${TRANSPORTADORAS_VALIDAS.join(', ')}`,
        });
    }

    try {
        const infoGuia = await consultarPorTransportadora(guia, transportadora);

        if (!infoGuia) {
            return res.status(404).json({
                success: false,
                message: `No se encontró información para la guía ${guia} en ${transportadora}.`,
            });
        }

        return res.json({
            success: true,
            data: {
                guia,
                transportadora,
                ...infoGuia,
            },
        });
    } catch (error) {
        console.error(`Error en GET /api/tracking/${guia}/${transportadora}:`, error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
});

export default router;
