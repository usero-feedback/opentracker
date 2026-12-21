// Called with an API key by programs, never with a visitor's cookies
const KEY_ONLY = /^\/(api|mcp)(\/|$)/

/** The page that sent this isn't on any of these hosts. A missing Origin isn't a browser's post or socket. */
export function hasForeignOrigin(request: Request, ...ours: (string | null)[]): boolean {
	const origin = request.headers.get('Origin')
	// `Origin: null` (sandboxed iframe, file://) doesn't parse and counts as foreign too
	return origin !== null && (!URL.canParse(origin) || !ours.includes(new URL(origin).host))
}

function isFromAnotherSite(request: Request): boolean {
	// Set by the browser, never by a page, and right even behind a proxy or dev server that changes Host
	switch (request.headers.get('Sec-Fetch-Site')) {
		case 'same-origin':
		case 'none':
			return false
		// same-site too: other sites share our domain
		case 'same-site':
		case 'cross-site':
			return true
		// Older browsers, plain http and programs don't send it. The two hosts differ only in local dev
		default:
			return hasForeignOrigin(request, new URL(request.url).host, request.headers.get('Host'))
	}
}

/** Else another site could submit our login or reset form and leave the visitor in someone else's account. */
export function refuseCrossSitePost(request: Request): Response | null {
	if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || KEY_ONLY.test(new URL(request.url).pathname)) return null
	return isFromAnotherSite(request) ? new Response('Forbidden', { status: 403 }) : null
}
