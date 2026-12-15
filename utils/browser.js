import puppeteer from 'puppeteer'
import puppeteerCore from 'puppeteer-core'
import puppeteerExtra, { addExtra } from 'puppeteer-extra'
import StealthPlugin from 'puppeteer-extra-plugin-stealth'
import chromium from '@sparticuz/chromium'
import playwright from 'playwright'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
let Camoufox
try {
	// Camoufox a veces tiene problemas de importación directa en ESM
	const camoufoxModule = require('camoufox')
	Camoufox = camoufoxModule.Camoufox
} catch (e) {
	console.warn(
		'[Browser] Camoufox no pudo cargarse, se usará Playwright Firefox estándar como respaldo:',
		e.message,
	)
}

// Registrar el plugin de stealth globalmente para Puppeteer
puppeteerExtra.use(StealthPlugin())

// puppeteer-core + stealth para producción (Vercel): sin esto Cloudflare ve navigator.webdriver=true y UA HeadlessChrome.
// Las evasiones se requieren con rutas estáticas: StealthPlugin las carga con require dinámico y @vercel/nft no las empaqueta.
const puppeteerCoreExtra = addExtra(puppeteerCore)
let stealthEvasionsLoaded = 0
let stealthDepsOk = false
{
	// dependencias de user-agent-override: se registran antes por nombre para que puppeteer-extra no las requiera dinámicamente (nft no las empaqueta)
	try {
		puppeteerCoreExtra.use(require('puppeteer-extra-plugin-user-data-dir')())
		puppeteerCoreExtra.use(require('puppeteer-extra-plugin-user-preferences')())
		stealthDepsOk = true
	} catch (e) {
		console.warn('[Browser] No se pudieron cargar las dependencias de stealth:', e.message)
	}
	const loaders = [
		() => require('puppeteer-extra-plugin-stealth/evasions/chrome.app'),
		() => require('puppeteer-extra-plugin-stealth/evasions/chrome.csi'),
		() => require('puppeteer-extra-plugin-stealth/evasions/chrome.loadTimes'),
		() => require('puppeteer-extra-plugin-stealth/evasions/chrome.runtime'),
		() => require('puppeteer-extra-plugin-stealth/evasions/iframe.contentWindow'),
		() => require('puppeteer-extra-plugin-stealth/evasions/media.codecs'),
		() => require('puppeteer-extra-plugin-stealth/evasions/navigator.hardwareConcurrency'),
		() => require('puppeteer-extra-plugin-stealth/evasions/navigator.languages'),
		() => require('puppeteer-extra-plugin-stealth/evasions/navigator.permissions'),
		() => require('puppeteer-extra-plugin-stealth/evasions/navigator.plugins'),
		() => require('puppeteer-extra-plugin-stealth/evasions/navigator.vendor'),
		() => require('puppeteer-extra-plugin-stealth/evasions/navigator.webdriver'),
		() => require('puppeteer-extra-plugin-stealth/evasions/sourceurl'),
		() => require('puppeteer-extra-plugin-stealth/evasions/user-agent-override'),
		() => require('puppeteer-extra-plugin-stealth/evasions/webgl.vendor'),
		() => require('puppeteer-extra-plugin-stealth/evasions/window.outerdimensions'),
	]
	for (const load of loaders) {
		try {
			puppeteerCoreExtra.use(load()())
			stealthEvasionsLoaded++
		} catch (e) {
			console.warn('[Browser] Evasión stealth omitida:', e.message)
		}
	}
}
let prodModeLogged = false

/**
 * Helper para verificar si la aplicación se ejecuta en modo Debug.
 */
export function isDebugMode() {
	return (
		process.env.DEBUG === 'true' ||
		process.argv.includes('--debug') ||
		process.argv.includes('debug')
	)
}

/**
 * Lanza una instancia de navegador Puppeteer configurada según el entorno.
 */
export async function launchBrowser(options = {}) {
	const debug = isDebugMode()
	// Always use local Puppeteer (or puppeteer-core in production).
	const isProduction =
		!debug &&
		(process.env.NODE_ENV === 'production' ||
			process.env.VERCEL === '1' ||
			process.env.AWS_EXECUTION_ENV ||
			process.env.LAMBDA_TASK_ROOT)

	if (isProduction) {
		try {
			// @sparticuz/chromium usa el build "headless shell": chromium.headless es
			// undefined y Puppeteer caería en headless nuevo (Target closed).
			// Se fuerza 'shell' y se generan los args según el README del paquete.
			// BROWSER_STEALTH=0 desactiva stealth (comportamiento anterior)
			const stealth = process.env.BROWSER_STEALTH !== '0'
			if (!prodModeLogged) {
				prodModeLogged = true
				console.log(`[Browser] Producción: chromium (stealth ${stealth ? `on, ${stealthEvasionsLoaded} evasiones, deps ${stealthDepsOk ? 'ok' : 'FALLO'}` : 'off'})`)
			}
			const launchOptions = {
				// --single-process impide crear contextos (createBrowserContext) y tumba el navegador en Vercel
				args: [
					...puppeteerCore.defaultArgs({ args: chromium.args, headless: 'shell' }),
					'--hide-scrollbars',
					'--disable-web-security',
				].filter((a) => a !== '--single-process'),
				defaultViewport: chromium.defaultViewport,
				executablePath: await chromium.executablePath(),
				headless: 'shell',
				ignoreHTTPSErrors: true,
				...options,
			}
			if (stealth) {
				try {
					return await puppeteerCoreExtra.launch(launchOptions)
				} catch (stealthError) {
					console.error(
						'[Browser] Error al lanzar con stealth, reintentando sin stealth:',
						stealthError.message,
					)
				}
			}
			return await puppeteerCore.launch(launchOptions)
		} catch (error) {
			console.error(
				'[Browser] Error al lanzar puppeteer-core en producción:',
				error.message,
			)
		}
	}

	const headlessValue = debug
		? false
		: options.headless !== undefined
			? options.headless
			: 'new'

	console.log(
		`[Browser] Iniciando Puppeteer con Stealth (headless: ${headlessValue})...`,
	)
	return await puppeteerExtra.launch({
		headless: headlessValue,
		args: [
			'--no-sandbox',
			'--disable-setuid-sandbox',
			'--disable-dev-shm-usage',
			'--disable-blink-features=AutomationControlled',
			'--disable-gpu',
			'--no-zygote',
			'--no-first-run',
			'--disable-extensions',
		],
		defaultViewport: { width: 1920, height: 1080 },
		...options,
	})
}

/**
 * Lanza una instancia de Camoufox o Playwright Firefox (mismo API)
 */
export async function launchCamoufox(options = {}) {
	const debug = isDebugMode()
	const isHeadless = debug
		? false
		: options.headless !== undefined
			? options.headless
			: true

	if (Camoufox) {
		console.log(
			`[Browser] Iniciando Camoufox (Playwright Stealth, headless: ${isHeadless})...`,
		)
		try {
			return await Camoufox({
				headless: isHeadless,
				...options,
			})
		} catch (error) {
			console.error(
				'[Browser] Error al lanzar Camoufox, intentando Playwright Firefox:',
				error.message,
			)
		}
	}

	// Respaldo a Playwright Firefox estándar (mismo API que Camoufox)
	console.log(
		`[Browser] Iniciando Playwright Firefox (headless: ${isHeadless})...`,
	)
	return await playwright.firefox.launch({
		headless: isHeadless,
		...options,
	})
}

let sharedBrowserPromise = null;
let sharedCamoufoxPromise = null;

export async function getSharedBrowser() {
	if (sharedBrowserPromise) {
		try {
			const browser = await sharedBrowserPromise;
			if (browser.isConnected()) {
				return browser;
			}
		} catch (e) {
			sharedBrowserPromise = null;
		}
	}
	sharedBrowserPromise = launchBrowser().catch(err => {
		sharedBrowserPromise = null;
		throw err;
	});
	return sharedBrowserPromise;
}

export async function getSharedCamoufox() {
	if (sharedCamoufoxPromise) {
		try {
			const browser = await sharedCamoufoxPromise;
			if (browser.isConnected && browser.isConnected()) {
				return browser;
			}
		} catch (e) {
			sharedCamoufoxPromise = null;
		}
	}
	sharedCamoufoxPromise = launchCamoufox().catch(err => {
		sharedCamoufoxPromise = null;
		throw err;
	});
	return sharedCamoufoxPromise;
}


