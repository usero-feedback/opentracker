// A readable cookie that only says "probably signed in". The static home page reads it to send people to their board.
// The session itself stays HttpOnly; a stale hint costs one redirect to /login, which clears it.
export const SIGNED_IN_HINT = 'ot_signed_in'
const MAX_AGE = 60 * 60 * 24 * 360

export function signedInHintCookie(signedIn: boolean, secure: boolean): string {
	const value = signedIn ? `${SIGNED_IN_HINT}=1; Max-Age=${MAX_AGE}` : `${SIGNED_IN_HINT}=; Max-Age=0`
	return `${value}; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`
}

export function hasSignedInHint(cookieHeader: string | null): boolean {
	return (cookieHeader ?? '').split(/;\s*/).includes(`${SIGNED_IN_HINT}=1`)
}

// Runs in <head> of the prerendered home page, before anything paints.
export const HOME_REDIRECT_SCRIPT = `if(document.cookie.split(/;\\s*/).indexOf('${SIGNED_IN_HINT}=1')>-1)location.replace('/tracker')`

// Keeps the hint in step with the session on board loads; a public board 200s for signed-out visitors too.
export async function withSignedInHint(
	request: Request,
	response: Response,
	isSignedIn: () => Promise<boolean>,
): Promise<Response> {
	const url = new URL(request.url)
	if (!/^\/tracker(\.data$|\/|$)/.test(url.pathname)) return response
	const secure = url.protocol === 'https:'
	const hinted = hasSignedInHint(request.headers.get('Cookie'))
	const location = response.headers.get('Location') ?? ''
	const toLogin = response.status >= 300 && response.status < 400 && location.startsWith('/login')
	if (toLogin && hinted) return appendCookie(response, signedInHintCookie(false, secure))
	if (response.status !== 200) return response
	const signedIn = await isSignedIn()
	if (signedIn && !hinted) return appendCookie(response, signedInHintCookie(true, secure))
	if (!signedIn && hinted) return appendCookie(response, signedInHintCookie(false, secure))
	return response
}

function appendCookie(response: Response, cookie: string): Response {
	const next = new Response(response.body, response)
	next.headers.append('Set-Cookie', cookie)
	return next
}
