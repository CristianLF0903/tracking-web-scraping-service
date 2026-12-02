import { consultarGuia } from './servientrega.js';
import { consultarGuiaAldia } from './aldia.js';
import { consultarGuiaSolex } from './solex.js';
import { consultarGuiaCoordinadora } from './coordinadora.js';
import { consultarGuiaEnvia } from './envia.js';
import { consultarGuiaRapidoOchoa } from './rapidoochoa.js';
import { consultarGuiaTCC } from './tcc.js';
import { consultarGuiaVeloenvios } from './veloenvios.js';
import { consultarGuiaTransprensa } from './transprensa.js';
import { consultarGuiaHaceb } from './haceb.js';
import { consultarGuiaMabe } from './mabe.js';

export const TRANSPORTADORAS_VALIDAS = [
    'servientrega', 'aldia', 'solexapp', 'coordinadora', 'envia',
    'rapidoochoa', 'tcc', 'veloenvios', 'transprensa', 'haceb', 'mabe'
];

// ─── Helper: despachar consulta según transportadora ──────────────────────────
export async function consultarPorTransportadora(guia, transportadora) {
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
