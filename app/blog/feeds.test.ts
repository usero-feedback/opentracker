import { describe, expect, it } from 'vitest'
import { buildSitemap } from './feeds'

describe('buildSitemap', () => {
	it('lists the privacy policy on our own site only', () => {
		expect(buildSitemap([], [], true)).toContain('<loc>https://tracker.usero.io/privacy</loc>')
		expect(buildSitemap([], [], false)).not.toContain('/privacy')
	})
})
