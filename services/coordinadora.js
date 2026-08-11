import { getSharedBrowser } from "../utils/browser.js";
import { COORDINADORA_URL_BASE } from "../config/constants.js";

function normalizarEstadoCoordinadora(estado) {
  const e = (estado || '').toLowerCase().trim();
  if (e.includes("novedad") || e.includes("devoluc") || e.includes("devuelt") || e.includes("incidenci") || e.includes("retenid") || e.includes("cancelad") || e.includes("no entregad") || e.includes("fallid")) {
    return "Novedad";
  }
  if (e.includes("en terminal origen")) return "Enviado";
  if (e.includes("entregado")) return "Entregado";

  const enCaminoCasos = ["en transporte", "en terminal destino", "en reparto"];
  if (enCaminoCasos.some((caso) => e.includes(caso))) {
    return "En camino";
  }

  return "En camino";
}

export async function consultarGuiaCoordinadora(guia) {
  const url = `${COORDINADORA_URL_BASE}${guia}`;
  let context = null;

  try {
    const browser = await getSharedBrowser();
    context = await browser.createBrowserContext();

    const page = await context.newPage();
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );

    await page.goto(url, {
      waitUntil: "networkidle2",
      timeout: 30000,
    });

    await page
      .waitForSelector(".detail.active", { timeout: 10000 })
      .catch(() => {
        console.warn(`Timeout waiting for tracking details for guide ${guia}`);
      });

    const trackingData = await page.evaluate(() => {
      const detailElements = document.querySelectorAll(".detail.active");

      if (detailElements.length === 0) {
        return null;
      }

      const lastDetail = detailElements[detailElements.length - 1];

      const dateElement = lastDetail.querySelector(".date");
      const descriptionElement = lastDetail.querySelector(".description");

      if (!dateElement || !descriptionElement) {
        return null;
      }

      return {
        date: dateElement.textContent.trim(),
        description: descriptionElement.textContent.trim(),
      };
    });



    if (trackingData) {
      const estadoNormalizado = normalizarEstadoCoordinadora(
        trackingData.description,
      );
      return {
        estadoActual: estadoNormalizado,
        estadoOriginal: trackingData.description,
        fechaActualizacion: trackingData.date,
        fechaEnvio: null,
        fechaEntrega:
          estadoNormalizado === "Entregado" ? trackingData.date : null,
      };
    } else {
      const pageInfo = await page
        .evaluate(() => {
          return {
            title: document.title,
            bodyText: document.body.innerText.substring(0, 500),
            hasError:
              document.body.innerText.includes("not found") ||
              document.body.innerText.includes("error"),
          };
        })
        .catch(() => ({}));

      console.warn(
        `[Coordinadora] No tracking details found for guide ${guia}. Page state:`,
        pageInfo,
      );
      return null;
    }
  } catch (error) {
    console.error(
      `Error consulting Coordinadora guide ${guia}:`,
      error.message,
    );
    return null;
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
  }
}
