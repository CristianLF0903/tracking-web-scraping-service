import { consultarGuia17track } from "./track17.js";

export { STATUS_17TRACK, mapStatus17track, parse17trackResponse, normalizarEstado17track as normalizarEstadoTCC } from "./track17.js";

export const TCC_CARRIER_CODE = 101181;

export function consultarGuiaTCC(guia, opts = {}) {
  return consultarGuia17track(guia, { ...opts, carrierCode: TCC_CARRIER_CODE, tag: "TCC" });
}
