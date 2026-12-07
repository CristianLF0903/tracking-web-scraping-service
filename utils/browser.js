import puppeteer from 'puppeteer'
import puppeteerCore from 'puppeteer-core'
import puppeteerExtra from 'puppeteer-extra'
import StealthPlugin from 'puppeteer-extra-plugin-stealth'
import chromium from '@sparticuz/chromium'
import playwright from 'playwright'
import { createRequire } from 'module'
import fs from 'fs' // DIAG
import os from 'os' // DIAG
import path from 'path' // DIAG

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

			// DIAG: diagnóstico temporal, solo con BROWSER_DIAG=true o en preview de Vercel
			const diag =
				process.env.BROWSER_DIAG === 'true' ||
				process.env.VERCEL_ENV === 'preview'
			if (!diag) return await puppeteerCore.launch(launchOptions)

			// DIAG: versión de un paquete leyendo su package.json
			const pkgVersion = (name) => {
				try {
					return JSON.parse(
						fs.readFileSync(
							path.join(process.cwd(), 'node_modules', name, 'package.json'),
							'utf8',
						),
					).version
				} catch (e) {
					try {
						return require(`${name}/package.json`).version
					} catch (e2) {
						return `error: ${e2.message}`
					}
				}
			}
			// DIAG: entorno, memoria, ruta del ejecutable y args finales
			console.log(
				'[Browser][DIAG]',
				JSON.stringify({
					node: process.version,
					arch: process.arch,
					totalMemMB: Math.round(os.totalmem() / 1048576),
					freeMemMB: Math.round(os.freemem() / 1048576),
					lambdaMemMB: process.env.AWS_LAMBDA_FUNCTION_MEMORY_SIZE,
					executablePath: launchOptions.executablePath,
					sparticuzChromium: pkgVersion('@sparticuz/chromium'),
					puppeteerCore: pkgVersion('puppeteer-core'),
					args: launchOptions.args,
				}),
			)

			// DIAG: dumpio envía stdout/stderr de Chromium a los logs de Vercel
			const browser = await puppeteerCore.launch({
				...launchOptions,
				dumpio: true,
			})
			browser.on('disconnected', () =>
				console.error('[Browser][DIAG] disconnected'),
			)
			try {
				console.log('[Browser][DIAG] version', await browser.version())
			} catch (e) {
				console.error('[Browser][DIAG] version error:', e.message)
			}
			// DIAG: archivos de /tmp relacionados con Chromium y existencia del binario
			try {
				console.log(
					'[Browser][DIAG] ls',
					JSON.stringify({
						tmp: fs
							.readdirSync('/tmp')
							.filter((f) => /chrom|al2|swiftshader/i.test(f)),
						exists: fs.existsSync(launchOptions.executablePath),
					}),
				)
			} catch (e) {
				console.error('[Browser][DIAG] ls error:', e.message)
			}
			// DIAG: smoke test; distingue contexto por defecto vs createBrowserContext
			try {
				const p = await browser.newPage()
				await p.close()
				console.log('[Browser][DIAG] smoke newPage OK')
			} catch (e) {
				console.error('[Browser][DIAG] smoke newPage FAIL:', e.message, e.stack)
			}
			return browser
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


