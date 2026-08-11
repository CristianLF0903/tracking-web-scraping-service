import { getSharedBrowser } from "../utils/browser.js";
import { HACEB_URL_BASE } from "../config/constants.js";

/**
 * Normaliza el estado de Haceb (DispatchTrack).
 */
function normalizarEstadoHaceb(estado) {
  const e = (estado || '').toLowerCase().trim();

  if (e.includes("novedad") || e.includes("devoluc") || e.includes("devuelt") || e.includes("incidenci") || e.includes("cancelad") || e.includes("fallid")) {
    return "Novedad";
  }

  if (e.includes("registrado") || e.includes("preparando")) {
    return "Enviado";
  }
  if (e.includes("destino") || e.includes("entregado")) {
    return "Entregado";
  }
  // "va en camino", etc.
  return "En camino";
}

export async function consultarGuiaHaceb(guia) {
  let context = null;

  try {
    const browser = await getSharedBrowser();
    context = await browser.createBrowserContext();
    const page = await context.newPage();

    // Configurar User Agent para parecer un navegador real
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );

    console.log(`[Haceb] Navegando al widget de DispatchTrack...`);
    await page.goto(HACEB_URL_BASE, {
      waitUntil: "networkidle2",
      timeout: 30000,
    });

    // Esperar que el formulario esté disponible
    await page.waitForSelector(".widget-box__input", { timeout: 15000 });

    // Escribir el número de cédula/guía
    await page.type(".widget-box__input", guia, { delay: 50 });

    // Preparar captura de la nueva ventana ( DispatchTrack suele abrir una nueva pestaña)
    const popupPromise = new Promise((resolve) =>
      context.once("targetcreated", async (target) => {
        const newPage = await target.page();
        resolve(newPage);
      })
    );

    await page.click("#submit_btn");

    const newPage = await popupPromise;

    if (!newPage) {
      console.warn(`[Haceb] No se abrió nueva ventana para guía ${guia}`);
      return null;
    }

    console.log(`[Haceb] Nueva ventana detectada, esperando timeline...`);

    // Esperar que la nueva página cargue el timeline
    await newPage.waitForSelector(".widget-result__tracking", {
      timeout: 30000,
    }).catch(() => {
        console.warn("[Haceb] Timeout esperando .widget-result__tracking");
    });

    // Extraer datos del timeline
    const timelineData = await newPage.evaluate(() => {
      const steps = Array.from(document.querySelectorAll(".step_horizontal"));
      if (steps.length === 0) return null;

      return steps.map((step) => {
        const estado =
          step.querySelector(".step__title b")?.textContent.trim() || "";
        const dateEl = step.querySelector(".step__content-date_horizontal");

        // El icono success indica si ese paso ya se completó
        const completado =
          step.querySelector(".step__icon_horizontal--success") !== null;

        let fecha = "";
        if (dateEl) {
          const raw = dateEl.innerHTML;
          const parts = raw.split(/<br\s*\/?>/i);
          const date = parts[0]?.trim() || "";
          const time = parts[1]?.trim() || "";
          fecha = `${date} ${time}`.trim();
        }

        return { fecha, estado, completado };
      });
    });



    if (timelineData && timelineData.length > 0) {
      // Buscar el último paso completado
      const completedSteps = timelineData.filter((s) => s.completado);
      const lastCompleted =
        completedSteps[completedSteps.length - 1] || timelineData[0];
      const firstItem = timelineData[0];
      const estadoNormalizado = normalizarEstadoHaceb(lastCompleted.estado);

      return {
        estadoActual: estadoNormalizado,
        estadoOriginal: lastCompleted.estado,
        fechaActualizacion: lastCompleted.fecha,
        fechaEnvio: firstItem.fecha,
        fechaEntrega:
          estadoNormalizado === "Entregado" ? lastCompleted.fecha : null,
      };
    }

    console.warn(`[Haceb] Timeline vacío para guía ${guia}`);
    return null;
  } catch (error) {
    console.error(`[Haceb] Error consultando guía ${guia}:`, error.message);
    return null;
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
  }
}
