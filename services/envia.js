import axios from "axios";
import * as cheerio from "cheerio";
import { ENVIA_URL_BASE } from "../config/constants.js";

function normalizarEstadoEnvia(estado) {
  const e = (estado || '').toLowerCase().trim();

  if (e.includes("novedad") || e.includes("devoluc") || e.includes("devuelt") || e.includes("incidenci") || e.includes("retenid") || e.includes("cancelad") || e.includes("reprogramad") || e.includes("fallid")) {
    return "Novedad";
  }

  if (e.includes("entregamos") || e.includes("entregado")) {
    return "Entregado";
  }

  if (
    e.includes("prepárate para") ||
    e.includes("movimiento") ||
    e.includes("proceso")
  ) {
    return "En camino";
  }

  if (e.includes("generada")) {
    return "Enviado";
  }

  // Casos generales para mantener consistencia
  if (
    e.includes("reparto") ||
    e.includes("transporte") ||
    e.includes("terminal") ||
    e.includes("vía")
  ) {
    return "En camino";
  }

  return "En camino";
}

/**
 * Extrae los eventos de tracking del HTML de Envía.
 * Busca nodos de texto que matcheen dd/mm/yyyy y sube al contenedor
 * más cercano que tenga un heading (h1-h6) + párrafo.
 */
function extraerEventos(html) {
  const $ = cheerio.load(html);
  const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
  const clean = (txt) => (txt ? txt.trim().replace(/\s+/g, " ") : null);

  const eventos = [];
  $("*").each((_, el) => {
    const directText = clean(
      $(el).contents().filter((_, c) => c.type === "text").text(),
    );
    if (!directText || !DATE_RE.test(directText)) return;

    let container = $(el);
    for (let i = 0; i < 4 && container.length; i++) {
      const heading = container.find("h1,h2,h3,h4,h5,h6").first();
      if (heading.length) {
        const desc = container.find("p").first();
        eventos.push({
          fecha: directText,
          titulo: clean(heading.text()),
          descripcion: desc.length ? clean(desc.text()) : null,
        });
        break;
      }
      container = container.parent();
    }
  });

  // Dedup (la página repite el estado actual en un stepper compacto sin <p>,
  // que el filtro heading+<p> ya suele descartar; esto es por seguridad)
  const vistos = new Set();
  return eventos.filter((ev) => {
    const key = `${ev.fecha}|${ev.titulo}`;
    if (vistos.has(key)) return false;
    vistos.add(key);
    return true;
  });
}

export async function consultarGuiaEnvia(guia) {
  try {
    const { data: html } = await axios.get(`${ENVIA_URL_BASE}${guia}`, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "es-CO,es;q=0.9",
      },
      timeout: 15000,
      validateStatus: (s) => s < 500, // manejar 404/guía inválida sin lanzar excepción
    });

    const eventos = extraerEventos(html);

    if (eventos.length === 0) {
      console.warn(
        `[Envia] Sin eventos para guía ${guia}. Título página: ${cheerio.load(html)("title").text()}`,
      );
      return null;
    }

    const ultimo = eventos[0];
    const generado =
      eventos.find((ev) => ev.titulo.toLowerCase().includes("generada")) ||
      eventos[eventos.length - 1];
    const estadoNormalizado = normalizarEstadoEnvia(ultimo.titulo);

    return {
      estadoActual: estadoNormalizado,
      estadoOriginal: ultimo.titulo,
      fechaActualizacion: ultimo.fecha,
      fechaEnvio: generado.fecha,
      fechaEntrega: estadoNormalizado === "Entregado" ? ultimo.fecha : null,
    };
  } catch (error) {
    console.error(`Error consultando guía Envia ${guia}:`, error.message);
    return null;
  }
}
