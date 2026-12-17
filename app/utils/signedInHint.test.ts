import { describe, expect, it } from 'vitest'
import { hasSignedInHint, signedInHintCookie, withSignedInHint } from './signedInHint'

const req = (path: string, cookie?: string) =>
	new Request(`https://tracker.usero.io${path}`, { headers: cookie ? { Cookie: cookie } : {} })
const signedIn = async () => true
const signedOut = async () => false

describe('signed-in hint', () => {
	it('reads the hint among other cookies', () => {
		expect(hasSignedInHint('a=1; ot_signed_in=1; b=2')).toBe(true)
		expect(hasSignedInHint('ot_signed_in=')).toBe(false)
		expect(hasSignedInHint(null)).toBe(false)
	})

	it('sets the hint on a board load without one', async () => {
		const res = await withSignedInHint(req('/tracker'), new Response('ok'), signedIn)
		expect(res.headers.get('Set-Cookie')).toBe(signedInHintCookie(true, true))
	})

	it('sets it on client navigations to the board too', async () => {
		const res = await withSignedInHint(req('/tracker.data'), new Response('ok'), signedIn)
		expect(res.headers.get('Set-Cookie')).toContain('ot_signed_in=1')
	})

	it('never sets it for a signed-out visitor on a public board', async () => {
		const page = new Response('ok')
		const res = await withSignedInHint(req('/tracker/abc'), page, signedOut)
		expect(res).toBe(page)
		expect(res.headers.get('Set-Cookie')).toBeNull()
	})

	it('clears a stale hint when a signed-out visitor loads a public board', async () => {
		const res = await withSignedInHint(req('/tracker/abc', 'ot_signed_in=1'), new Response('ok'), signedOut)
		expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0')
	})

	it('clears a stale hint when the board sends you to login', async () => {
		const redirect = new Response(null, { status: 302, headers: { Location: '/login?redirectTo=%2Ftracker' } })
		const res = await withSignedInHint(req('/tracker', 'ot_signed_in=1'), redirect, signedOut)
		expect(res.headers.get('Set-Cookie')).toContain('Max-Age=0')
	})

	it('leaves other paths and already hinted loads alone', async () => {
		const page = new Response('ok')
		expect(await withSignedInHint(req('/blog'), page, signedIn)).toBe(page)
		expect(await withSignedInHint(req('/trackers'), page, signedIn)).toBe(page)
		expect(await withSignedInHint(req('/tracker', 'ot_signed_in=1'), page, signedIn)).toBe(page)
	})
})
