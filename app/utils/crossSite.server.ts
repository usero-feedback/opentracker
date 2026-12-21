// Called with an API key by programs, never with a visitor's cookies
const KEY_ONLY = /^\/(api|mcp)(\/|$)/

/** The page that sent this is on another site, so the visitor may not know about it. A missing Origin isn't a browser's form. */
export function isFromAnotherSite(request: Request): boolean {
	const origin = request.headers.get('Origin')
	if (origin === null) return false
	// Always the same on Cloudflare. Vite dev gives a socket a portless URL, and any other request an internal Host header
	const ours = [new URL(request.url).host, request.headers.get('Host')]
	// `Origin: null` (sandboxed iframe, file://) doesn't parse and counts as another site too
	return !URL.canParse(origin) || !ours.includes(new URL(origin).host)
}

/** Else another site could submit our login or reset form and leave the visitor in someone else's account. */
export function refuseCrossSitePost(request: Request): Response | null {
	if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || KEY_ONLY.test(new URL(request.url).pathname)) return null
	return isFromAnotherSite(request) ? new Response('Forbidden', { status: 403 }) : null
}
