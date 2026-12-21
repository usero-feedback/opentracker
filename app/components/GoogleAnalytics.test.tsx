import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GoogleAnalytics, HIDDEN_FROM_ANALYTICS } from '~/components/GoogleAnalytics'

describe('GoogleAnalytics', () => {
	it.each([
		'/invite/tok_1',
		'/login?redirectTo=%2Finvite%2Ftok_1',
		'/signup?redirectTo=/invite/tok_1',
		'/tracker/abc',
		'/tracker/abc/members',
	])('is off on %s, which would give away an invite or a board name', path => expect(HIDDEN_FROM_ANALYTICS.test(path)).toBe(true))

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

	it('checks the address at every send', () => {
		expect(renderToStaticMarkup(<GoogleAnalytics gaId='G-TEST' />)).toContain(
			`'ga-disable-G-TEST', { get: () => ${String(HIDDEN_FROM_ANALYTICS)}.test(`,
		)
	})
})
