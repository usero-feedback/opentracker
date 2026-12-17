import { describe, expect, it } from 'vitest'
import { hasSignedInHint, signedInHintCookie, withSignedInHint } from './signedInHint'

const req = (path: string, cookie?: string) =>
	new Request(`https://tracker.usero.io${path}`, { headers: cookie ? { Cookie: cookie } : {} })

describe('signed-in hint', () => {
	it('reads the hint among other cookies', () => {
		expect(hasSignedInHint('a=1; ot_signed_in=1; b=2')).toBe(true)
		expect(hasSignedInHint('ot_signed_in=')).toBe(false)
		expect(hasSignedInHint(null)).toBe(false)
	})

	it('sets the hint on a board load without one', () => {
		const res = withSignedInHint(req('/tracker'), new Response('ok'))
		expect(res.headers.get('Set-Cookie')).toBe(signedInHintCookie(true, true))
	})

	it('sets it on client navigations to the board too', () => {
		const res = withSignedInHint(req('/tracker.data'), new Response('ok'))
		expect(res.headers.get('Set-Cookie')).toContain('ot_signed_in=1')
	})

	it('clears a stale hint when the board sends you to login', () => {
		const redirect = new Response(null, { status: 302, headers: { Location: '/login?redirectTo=%2Ftracker' } })
		const res = withSignedInHint(req('/tracker', 'ot_signed_in=1'), redirect)
		expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0')
	})

	it('leaves other paths and already hinted loads alone', () => {
		const page = new Response('ok')
		expect(withSignedInHint(req('/blog'), page)).toBe(page)
		expect(withSignedInHint(req('/trackers'), page)).toBe(page)
		expect(withSignedInHint(req('/tracker', 'ot_signed_in=1'), page)).toBe(page)
	})
})
