#!/usr/bin/env node
// postbuild: renders the home page and the blog through the built Worker into build/client, served before the Worker runs.
// A page that fails a check stays SSR; any other failure leaves every page SSR. The build stays green either way.
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unstable_readConfig } from 'wrangler'
import {
	checkPrerenderedHtml,
	htmlFileFor,
	isStampedHtml,
	routesFromSitemap,
	stampHtml,
	stripHeadersBlock,
	withHeadersBlock,
} from './lib.mjs'

const BOOT_TIMEOUT_MS = 90_000
const RENDER_TIMEOUT_MS = 30_000

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const clientDir = join(root, 'build/client')
const headersPath = join(clientDir, '_headers')
const stateDir = join(root, '.wrangler/prerender')

function stampedFiles(dir) {
	if (!existsSync(dir)) return []
	const found = []
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name)
		if (entry.isDirectory() && entry.name !== 'assets') found.push(...stampedFiles(path))
		if (!entry.isFile() || !entry.name.endsWith('.html')) continue
		const fd = openSync(path, 'r')
		const head = Buffer.alloc(64)
		const bytes = readSync(fd, head, 0, head.length, 0)
		closeSync(fd)
		if (isStampedHtml(head.toString('utf8', 0, bytes))) found.push(path)
	}
	return found
}

// Serving switches on the file alone, so it goes first; the _headers rules are decoration.
function resetToSsr() {
	for (const file of stampedFiles(clientDir)) rmSync(file)
	if (existsSync(headersPath)) writeFileSync(headersPath, stripHeadersBlock(readFileSync(headersPath, 'utf8')))
}

function freePort() {
	return new Promise((resolvePort, reject) => {
		const server = createServer()
		server.unref()
		server.on('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			server.close(() => (typeof address === 'object' && address ? resolvePort(address.port) : reject(new Error('no port'))))
		})
	})
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function waitForServer(base, child) {
	const deadline = Date.now() + BOOT_TIMEOUT_MS
	while (Date.now() < deadline) {
		if (child.exitCode !== null) throw new Error(`wrangler dev exited with code ${child.exitCode}`)
		try {
			const res = await fetch(`${base}/robots.txt`, { signal: AbortSignal.timeout(2_000) })
			if (res.ok) return
		} catch {
			// not listening yet
		}
		await sleep(500)
	}
	throw new Error(`wrangler dev did not come up within ${BOOT_TIMEOUT_MS / 1000} s`)
}

// npx starts wrangler, which starts workerd: kill the whole group or workerd outlives the build.
async function stopGroup(child) {
	if (child.exitCode !== null || child.signalCode !== null) return
	const exited = new Promise(r => child.once('exit', r))
	try {
		process.kill(-child.pid, 'SIGTERM')
	} catch {
		return
	}
	const timedOut = await Promise.race([exited.then(() => false), sleep(5_000).then(() => true)])
	if (timedOut) {
		try {
			process.kill(-child.pid, 'SIGKILL')
		} catch {
			// already gone
		}
	}
}

function readEnvVars(target) {
	const config = unstable_readConfig(
		{ config: join(root, 'wrangler.jsonc'), env: target === 'prod' ? undefined : target },
		{ hideWarnings: true },
	)
	return Object.fromEntries(Object.entries(config.vars).filter(([, value]) => typeof value === 'string'))
}

// The ids the page should carry: the vars, or ours when this build is for tracker.usero.io (app/utils/frontendConfig.ts)
function expectedIds(target, vars) {
	const { routes = [] } = unstable_readConfig({ config: join(root, 'wrangler.jsonc') }, { hideWarnings: true })
	const hosted = target === 'prod' && routes.some(route => (route.pattern ?? route).startsWith('tracker.usero.io/'))
	return hosted ? { ...JSON.parse(readFileSync(join(root, 'hosted-site.json'), 'utf8')), ...vars } : vars
}

async function renderPage(base, route, expected) {
	try {
		const res = await fetch(`${base}${route}`, { redirect: 'manual', signal: AbortSignal.timeout(RENDER_TIMEOUT_MS) })
		const html = await res.text()
		if (res.status !== 200) return { route, ok: false, reason: `status ${res.status}` }
		if (res.headers.get('set-cookie')) return { route, ok: false, reason: 'set a cookie' }
		const problems = checkPrerenderedHtml(html, { ...expected, route }, path => existsSync(join(clientDir, path)))
		if (problems.length > 0) return { route, ok: false, reason: problems.join('; ') }
		return { route, ok: true, html }
	} catch (error) {
		return { route, ok: false, reason: error instanceof Error ? error.message : String(error) }
	}
}

async function render(target) {
	// No cookie reaches the rendered pages, so the session secret only has to exist.
	const vars = { ...readEnvVars(target), SESSION_SECRET: 'prerender-only' }

	mkdirSync(stateDir, { recursive: true })
	// An empty env file stops wrangler reading .dev.vars, so a local run renders what CI does.
	const emptyEnvFile = join(stateDir, 'empty.env')
	writeFileSync(emptyEnvFile, '')
	const [port, inspectorPort] = [await freePort(), await freePort()]
	const args = [
		'wrangler',
		'dev',
		// wrangler.jsonc's main is the source entry the dev server runs; this is the built Worker
		'build/server/index.js',
		'--config',
		'wrangler.jsonc',
		...(target === 'prod' ? [] : ['--env', target]),
		'--ip',
		'127.0.0.1',
		'--port',
		String(port),
		'--inspector-port',
		String(inspectorPort),
		'--persist-to',
		join(stateDir, 'state'),
		'--env-file',
		emptyEnvFile,
		'--show-interactive-dev-session=false',
		'--log-level',
		'warn',
		...Object.entries(vars).flatMap(([key, value]) => ['--var', `${key}:${value}`]),
	]
	const child = spawn('npx', args, { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
	let output = ''
	child.stdout.on('data', chunk => (output += chunk))
	child.stderr.on('data', chunk => (output += chunk))

	try {
		const base = `http://127.0.0.1:${port}`
		await waitForServer(base, child)

		// Same list search engines get, so a page is prerendered exactly when it is published.
		const sitemap = await fetch(`${base}/sitemap.xml`, { signal: AbortSignal.timeout(RENDER_TIMEOUT_MS) })
		if (!sitemap.ok) throw new Error(`/sitemap.xml returned ${sitemap.status}`)
		const routes = routesFromSitemap(await sitemap.text())
		if (routes.length === 0) throw new Error('the sitemap lists no pages')

		const ids = expectedIds(target, vars)
		const expected = {
			renderHost: `127.0.0.1:${port}`,
			gaId: ids.GOOGLE_ANALYTICS_ID ?? null,
			cfWebAnalyticsToken: vars.ENVIRONMENT === 'prod' ? (ids.CLOUDFLARE_WEB_ANALYTICS_TOKEN ?? null) : null,
		}
		const results = await Promise.all(routes.map(route => renderPage(base, route, expected)))
		const pages = results.filter(result => result.ok)
		if (pages.length === 0) throw new Error(`every page failed: ${results.map(r => `${r.route} (${r.reason})`).join(', ')}`)

		const stampedAt = new Date().toISOString()
		for (const page of pages) {
			const file = join(clientDir, htmlFileFor(page.route))
			mkdirSync(dirname(file), { recursive: true })
			writeFileSync(file, stampHtml(page.html, stampedAt))
		}
		const headers = existsSync(headersPath) ? readFileSync(headersPath, 'utf8') : ''
		writeFileSync(
			headersPath,
			withHeadersBlock(
				headers,
				pages.map(page => page.route),
				stampedAt,
			),
		)

		console.log(`prerender: wrote ${pages.length} of ${results.length} pages (${target}, ${stampedAt})`)
		const failed = results.filter(result => !result.ok)
		if (failed.length > 0) {
			const lines = failed.map(result => `${result.route}: ${result.reason}`)
			console.error(
				`\n${'!'.repeat(72)}\nWARNING: ${failed.length} pages failed a check and stay SSR\n${lines.join('\n')}\n${'!'.repeat(72)}\n`,
			)
			if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Pages not prerendered::${lines.join(' | ').slice(0, 1_000)}`)
		}
	} catch (error) {
		throw new Error(
			`${error instanceof Error ? error.message : String(error)}\n--- wrangler dev output ---\n${output.slice(-3_000)}`,
		)
	} finally {
		await stopGroup(child)
	}
}

async function main() {
	resetToSsr()
	const target = process.env.PRERENDER_ENV ?? 'prod'
	if (process.env.PRERENDER_SKIP === '1') {
		console.log('prerender: skipped (PRERENDER_SKIP=1); the home page and blog stay SSR')
		return
	}
	try {
		if (target !== 'prod' && target !== 'preview') throw new Error(`PRERENDER_ENV must be prod or preview, got "${target}"`)
		await render(target)
	} catch (error) {
		resetToSsr()
		const message = error instanceof Error ? error.message : String(error)
		console.error(
			`\n${'!'.repeat(72)}\nWARNING: pages were NOT prerendered, the home page and blog stay SSR\n${message}\n${'!'.repeat(72)}\n`,
		)
		if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Prerender skipped::${message.split('\n')[0]}`)
	}
}

await main()
