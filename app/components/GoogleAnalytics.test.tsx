import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GoogleAnalytics, HIDDEN_FROM_ANALYTICS } from '~/components/GoogleAnalytics'

describe('GoogleAnalytics', () => {
	it.each([
		'/invite/tok_1',
		'/login?redirectTo=%2Finvite%2Ftok_1',
		'/signup?redirectTo=/invite/tok_1',
		'/tracker/abc',
		'/forgot-password',
		'/reset-password',
		'/tracker/abc/members',
	])('is off on %s, which would give away an invite, a reset or a board name', path =>
		expect(HIDDEN_FROM_ANALYTICS.test(path)).toBe(true),
	)

	it.each([
		'/',
		'/login',
		'/login?redirectTo=%2Ftracker%2Fabc',
		'/blog/invites',
		'/tracker',
		'/tracker?list',
		'/tracker/new',
		'/tracker/import?x=1',
	])('is on on %s', path => expect(HIDDEN_FROM_ANALYTICS.test(path)).toBe(false))

	it('checks the address at every send, and never loads when the visit starts on a hidden page', () => {
		const html = renderToStaticMarkup(<GoogleAnalytics gaId='G-TEST' />)
		expect(html).toContain(`const pattern = ${String(HIDDEN_FROM_ANALYTICS)};`)
		expect(html).toContain("'ga-disable-G-TEST', { get: hidden }")
		expect(html).toContain("if (hidden() || pattern.test(document.referrer.replace(location.origin, ''))) return;")
		// Set once, it would go out with every later page
		expect(html).not.toContain('page_path')
	})
})
