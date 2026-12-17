// Pure helpers for scripts/prerender/prerender.mjs, kept apart so they can be unit tested.

export const CANONICAL_ORIGIN = 'https://tracker.usero.io'
export const HEADERS_BEGIN = '# BEGIN prerendered pages (scripts/prerender, rewritten on every build)'
export const HEADERS_END = '# END prerendered pages'
export const STAMP_PREFIX = '<!-- x-prerendered: '

/** Every sitemap path on our origin, in order, without duplicates. */
export function routesFromSitemap(xml, origin = CANONICAL_ORIGIN) {
	const escaped = origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const pattern = new RegExp(`<loc>${escaped}(/[^<]*)</loc>`, 'g')
	return [...new Set([...xml.matchAll(pattern)].map(match => match[1]))]
}

/** `/` -> `index.html`, `/blog` -> `blog.html`, `/blog/a` -> `blog/a.html`. Anything else stays SSR. */
export function htmlFileFor(route) {
	if (route === '/') return 'index.html'
	if (!/^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(route)) throw new Error(`Not a prerenderable route: ${route}`)
	return `${route.slice(1)}.html`
}

/** `/` and `/blog` get their own rule, `/blog/a` shares `/blog/*`. */
export function headerRuleFor(route) {
	const [, first, ...rest] = route.split('/')
	if (first === '') return '/'
	return rest.length === 0 ? `/${first}` : `/${first}/*`
}

export function stripHeadersBlock(text) {
	const start = text.indexOf(HEADERS_BEGIN)
	if (start === -1) return text
	const end = text.indexOf(HEADERS_END, start)
	if (end === -1) throw new Error('_headers has a prerender BEGIN marker without an END marker')
	const before = text.slice(0, start).replace(/\n+$/, '\n')
	const after = text.slice(end + HEADERS_END.length).replace(/^\n+/, '')
	return before + after
}

export function withHeadersBlock(text, routes, stampedAt) {
	const base = stripHeadersBlock(text).replace(/\n*$/, '\n')
	const patterns = [...new Set(routes.map(headerRuleFor))]
	const rules = patterns.map(pattern =>
		[pattern, '  Cache-Control: public, max-age=0, must-revalidate', `  X-Prerendered: ${stampedAt}`].join('\n'),
	)
	return `${base}${HEADERS_BEGIN}\n${rules.join('\n')}\n${HEADERS_END}\n`
}

/** The proof a file was prerendered, as a comment: React hydrates <head> and rejects extra elements. */
export function stampHtml(html, stampedAt) {
	const doctype = /^<!DOCTYPE html>/i.exec(html)
	if (!doctype) throw new Error('HTML does not start with a doctype')
	return `${doctype[0]}${STAMP_PREFIX}${stampedAt} -->${html.slice(doctype[0].length)}`
}

export function isStampedHtml(head) {
	const doctype = /^<!DOCTYPE html>/i.exec(head)
	return doctype !== null && head.slice(doctype[0].length).startsWith(STAMP_PREFIX)
}

// Everything that must hold before a page is written; an empty list means safe to serve.
export function checkPrerenderedHtml(html, expected, assetExists) {
	const problems = []
	const need = (ok, message) => {
		if (!ok) problems.push(message)
	}
	need(/^<!DOCTYPE html>/i.test(html), 'no doctype')
	need(html.includes('window.__reactRouterContext'), 'no React Router context (hydration would fail)')
	// Signed-in people are sent to their board from the home page, before the stylesheets load.
	const redirectAt = html.indexOf('id="home-signed-in-redirect"')
	const cssAt = html.search(/<link[^>]*rel="stylesheet"/)
	const redirectOk = expected.route === '/' ? redirectAt !== -1 && (cssAt === -1 || redirectAt < cssAt) : redirectAt === -1
	need(redirectOk, 'home redirect script missing, late, or on the wrong page')
	need(!/["'(]https?:\/\/(localhost|127\.0\.0\.1)\b/.test(html), 'contains a local URL')
	need(!html.includes(`//${expected.renderHost}`), `contains the render host ${expected.renderHost}`)
	if (expected.gaId) need(html.includes(`gtag('config', '${expected.gaId}'`), `GA id ${expected.gaId} missing`)
	const cfSnippets = html.split('static.cloudflareinsights.com/beacon.min.js').length - 1
	if (expected.cfWebAnalyticsToken) {
		need(cfSnippets === 1, 'Cloudflare Web Analytics missing or doubled')
	} else {
		need(cfSnippets === 0, 'Cloudflare Web Analytics present without a prod token')
	}
	const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html)
	need(canonical?.[1] === `${CANONICAL_ORIGIN}${expected.route}`, `canonical is ${canonical?.[1] ?? 'missing'}`)
	need(/<meta property="og:site_name" content="opentracker"/.test(html), 'og:site_name is not opentracker')
	const assets = new Set([...html.matchAll(/\/assets\/[A-Za-z0-9._-]+/g)].map(match => match[0]))
	need([...assets].some(path => path.endsWith('.css')), 'no stylesheet')
	for (const path of assets) need(assetExists(path), `${path} is not in build/client`)
	return problems
}
