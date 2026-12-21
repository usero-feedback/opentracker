// Called with an API key by programs, never with a visitor's cookies
const KEY_ONLY = /^\/(api|mcp)(\/|$)/

/** The page that sent this is on another site, so the visitor may not know about it. A missing Origin isn't a browser's form. */
export function isFromAnotherSite(request: Request): boolean {
	const origin = request.headers.get('Origin')
	// The Host header, since vite dev hands the Worker a portless URL
	const host = request.headers.get('Host') ?? new URL(request.url).host
	// `Origin: null` (sandboxed iframe, file://) doesn't parse and counts as another site too
	return origin !== null && (!URL.canParse(origin) || new URL(origin).host !== host)
}

/** Else another site could submit our login or reset form and leave the visitor in someone else's account. */
export function refuseCrossSitePost(request: Request): Response | null {
	if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || KEY_ONLY.test(new URL(request.url).pathname)) return null
	return isFromAnotherSite(request) ? new Response('Forbidden', { status: 403 }) : null
}
