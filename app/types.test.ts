import { describe, expect, it } from 'vitest'
import { getRedirectToFromSearchParams } from './types'

const redirectTo = (value: string) => getRedirectToFromSearchParams(new URLSearchParams({ redirectTo: value }))

describe('getRedirectToFromSearchParams', () => {
	it.each([
		'https://evil.example',
		'//evil.example',
		'/\\evil.example',
		'\\\\evil.example',
		'/\t/evil.example',
		'/\n\\evil.example',
		'/.//evil.example',
		'/x/..//evil.example',
		'javascript:alert(1)',
		'evil.example',
		'',
	])('refuses %j, which leaves this site', value => {
		expect(redirectTo(value)).toBeNull()
	})

	it('keeps a path on this site, with its query and hash', () => {
		expect(redirectTo('/tracker/abc?story=12#comments')).toBe('/tracker/abc?story=12#comments')
		expect(redirectTo('/invite/token')).toBe('/invite/token')
	})

	it('is null without a redirect', () => {
		expect(getRedirectToFromSearchParams(new URLSearchParams())).toBeNull()
	})
})
