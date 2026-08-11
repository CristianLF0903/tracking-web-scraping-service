import { getSharedBrowser } from "../utils/browser.js";
import { MABE_URL_BASE } from "../config/constants.js";

function normalizarEstadoMabe(estado) {
  const e = (estado || '').toLowerCase().trim();

  if (!e || e === '\xa0') {
    return "En camino";
  }
  if (e.includes("novedad") || e.includes("devoluc") || e.includes("devuelt") || e.includes("incidenci") || e.includes("cancelad") || e.includes("fallid")) {
    return "Novedad";
  }
  if (e.includes("entregado")) {
    return "Entregado";
  }
  if (e.includes("camino") || e.includes("ruta") || e.includes("transit")) {
    return "En camino";
  }
  return "Enviado";
}

export async function consultarGuiaMabe(guia) {
  let context = null;

  try {
    const browser = await getSharedBrowser();
    context = await browser.createBrowserContext();
    const page = await context.newPage();

    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    );

    console.log(`[Mabe] Navegando al portal de seguimiento...`);
    await page.goto(MABE_URL_BASE, {
      waitUntil: "networkidle2",
      timeout: 30000,
    });

    // Cerrar el catálogo inicial antes de interactuar con el formulario
    console.log(`[Mabe] Cerrando catálogo inicial...`);
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle2", timeout: 15000 }).catch(() => {}),
      page.click("#ctl00_ContentPlaceHolderBody_btnCatExit"),
    ]);

    // Esperar el formulario
    await page.waitForSelector("#ctl00_ContentPlaceHolderBody_ddlPaises", { timeout: 15000 });

    // Seleccionar Colombia y esperar posible postback de ASP.NET
    await page.select("#ctl00_ContentPlaceHolderBody_ddlPaises", "CAA");
    await page.waitForNetworkIdle({ timeout: 5000 }).catch(() => {});

    // Llenar el número de pedido
    const inputPedido = "#ctl00_ContentPlaceHolderBody_txtNumeroPedido";
    await page.waitForSelector(inputPedido, { timeout: 10000 });
    await page.type(inputPedido, guia, { delay: 50 });

    console.log(`[Mabe] Enviando formulario para pedido ${guia}...`);

    // Clic en buscar y esperar el postback ASP.NET
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle2", timeout: 30000 }),
      page.click("#ctl00_ContentPlaceHolderBody_b_ImageButton1"),
    ]);

    // Esperar la tabla de resultados
    const tablaSelector = "#ctl00_ContentPlaceHolderBody_grvSeguimientoPedidoSAP";
    await page.waitForSelector(tablaSelector, { timeout: 15000 }).catch(() => {
      console.warn("[Mabe] Timeout esperando tabla de resultados");
    });

    const resultado = await page.evaluate((sel) => {
      const tabla = document.querySelector(sel);
      if (!tabla) return null;

      // Excluir la fila de cabecera (usa <th>, no <td>)
      const filas = Array.from(tabla.querySelectorAll("tbody tr")).filter(
        (tr) => tr.querySelector("td")
      );
      if (filas.length === 0) return null;

      const celdas = Array.from(filas[0].querySelectorAll("td"));
      if (celdas.length < 8) return null;

      return {
        nombreCliente: celdas[1]?.textContent.trim() || "",
        ordenWeb:      celdas[2]?.textContent.trim() || "",
        ordenERP:      celdas[3]?.textContent.trim() || "",
        estatus:       celdas[4]?.textContent.trim() || "",
        fechaCarga:    celdas[5]?.textContent.trim() || "",
        fechaPedido:   celdas[6]?.textContent.trim() || "",
        fechaEntrega:  celdas[7]?.textContent.trim() || "",
        sku:           celdas[8]?.textContent.trim() || "",
      };
    }, tablaSelector);



    if (!resultado) {
      console.warn(`[Mabe] Sin resultados para pedido ${guia}`);
      return null;
    }

    const estadoNormalizado = normalizarEstadoMabe(resultado.estatus);

    return {
      estadoActual:       estadoNormalizado,
      estadoOriginal:     resultado.estatus || "Sin estado",
      fechaActualizacion: resultado.fechaPedido,
      fechaEnvio:         resultado.fechaCarga,
      fechaEntrega:       estadoNormalizado === "Entregado" ? resultado.fechaEntrega : null,
      nombreCliente:      resultado.nombreCliente,
      ordenWeb:           resultado.ordenWeb,
      ordenERP:           resultado.ordenERP,
      sku:                resultado.sku,
    };
  } catch (error) {
    console.error(`[Mabe] Error consultando pedido ${guia}:`, error.message);
    return null;
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
  }
}
