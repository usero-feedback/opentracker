import { describe, expect, it } from 'vitest'
import { safeEnv } from './localEnv.server'

const db = { name: 'a binding' }
const live = {
	DB: db,
	SESSION_SECRET: 'session',
	ENVIRONMENT: 'prod',
	SENTRY_DSN: 'https://key@sentry.io/1',
	SES_AWS_ACCESS_KEY_ID: 'id',
	SES_AWS_SECRET_ACCESS_KEY: 'secret',
	GOOGLE_ANALYTICS_API_SECRET: 'ga-secret',
	STRIPE_SECRET_KEY: 'sk_live',
	STRIPE_WEBHOOK_SECRET: 'whsec',
	GOOGLE_ANALYTICS_ID: 'G-1',
	CLOUDFLARE_WEB_ANALYTICS_TOKEN: 'token',
}
const local = new Request('http://localhost:5173/')
const deployed = new Request('https://tracker.usero.io/', { headers: { 'cf-ray': '8f0-SYD' } })

describe('safeEnv', () => {
	it('drops every outside service on the dev server, even through a Cloudflare tunnel with live keys', () => {
		const kept = { DB: db, SESSION_SECRET: 'session', ENVIRONMENT: 'prod' }
		expect(safeEnv(live, local, true)).toEqual(kept)
		expect(safeEnv(live, deployed, true)).toEqual(kept)
	})

	it('drops the server keys from a build run locally, but keeps the page ids prerendering needs', () => {
		expect(safeEnv(live, local, false)).toEqual({
			DB: db,
			SESSION_SECRET: 'session',
			ENVIRONMENT: 'prod',
			GOOGLE_ANALYTICS_ID: 'G-1',
			CLOUDFLARE_WEB_ANALYTICS_TOKEN: 'token',
		})
	})

	it('leaves the deployed Worker its whole env, and never changes the original', () => {
		expect(safeEnv(live, deployed, false)).toBe(live)
		safeEnv(live, local, true)
		expect(live.SENTRY_DSN).toBe('https://key@sentry.io/1')
	})
})
