import type { AppLoadContext } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { fromHeader, isEmailConfigured } from './email.server'

vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const context = (vars: Record<string, string>) =>
	({ cloudflare: { env: { SESSION_SECRET: 's', ...vars } } }) as unknown as AppLoadContext

describe('email setup', () => {
	const configured = {
		SES_AWS_ACCESS_KEY_ID: 'k',
		SES_AWS_SECRET_ACCESS_KEY: 's',
		EMAIL_FROM: 'opentracker <notifications@usero.io>',
	}

	it('sends only outside local dev, with SES keys and EMAIL_FROM all set', () => {
		expect(isEmailConfigured(context({ ...configured, ENVIRONMENT: 'prod' }))).toBe(true)
		expect(isEmailConfigured(context({ ...configured, ENVIRONMENT: 'preview' }))).toBe(true)
		expect(isEmailConfigured(context({ ...configured, ENVIRONMENT: 'local' }))).toBe(false)
		expect(isEmailConfigured(context({ ...configured, ENVIRONMENT: 'dev' }))).toBe(false)
		expect(isEmailConfigured(context({ ENVIRONMENT: 'prod', EMAIL_FROM: 'a@example.com' }))).toBe(false)
	})

	it('keeps a name already in EMAIL_FROM and adds one to a bare address', () => {
		expect(fromHeader('opentracker <notifications@usero.io>', 'opentracker')).toBe('opentracker <notifications@usero.io>')
		expect(fromHeader('notifications@usero.io', 'opentracker')).toBe('opentracker <notifications@usero.io>')
	})
})
