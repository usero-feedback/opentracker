import { describe, expect, it } from 'vitest'
import hostedSiteIds from '../../hosted-site.json'
import { buildFrontendConfig } from './frontendConfig'

const nothing = { gaId: undefined, cfWebAnalyticsToken: undefined, useroClientId: undefined }

describe('buildFrontendConfig', () => {
	it('sends nothing anywhere from a self-hosted copy with default settings', () => {
		expect(buildFrontendConfig({ ENVIRONMENT: 'prod' }, false)).toEqual({ environment: 'prod', ...nothing })
	})

	it('uses our ids on tracker.usero.io, and not in its previews or local dev', () => {
		expect(buildFrontendConfig({ ENVIRONMENT: 'prod' }, true)).toEqual({
			environment: 'prod',
			gaId: hostedSiteIds.GOOGLE_ANALYTICS_ID,
			cfWebAnalyticsToken: hostedSiteIds.CLOUDFLARE_WEB_ANALYTICS_TOKEN,
			useroClientId: hostedSiteIds.USERO_CLIENT_ID,
		})
		expect(buildFrontendConfig({ ENVIRONMENT: 'preview' }, true)).toEqual({ environment: 'preview', ...nothing })
		expect(buildFrontendConfig({}, true)).toEqual({ environment: 'dev', ...nothing })
	})

	it('takes the ids a self-hoster sets', () => {
		const vars = { ENVIRONMENT: 'prod', GOOGLE_ANALYTICS_ID: 'G-MINE', USERO_CLIENT_ID: 'client_mine' }
		expect(buildFrontendConfig(vars, false)).toMatchObject({ gaId: 'G-MINE', useroClientId: 'client_mine' })
	})
})
