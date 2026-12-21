import type { AppLoadContext } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Avoid pulling in the real @aws-sdk/client-ses (broken module resolution in this env, unrelated to this test).
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

import { formatAdminEmail, trackEvent } from './events.server'

describe('formatAdminEmail sign_up', () => {
	it('uses the email when present', () => {
		const { subject } = formatAdminEmail('sign_up', { method: 'email', email: 'a@b.com', userId: 'u1' })
		expect(subject).toBe('New signup: a@b.com')
	})

	it('falls back to the user id when email is missing, never "undefined"', () => {
		const { subject } = formatAdminEmail('sign_up', { method: 'email', userId: 'u1' })
		expect(subject).toBe('New signup: user u1')
		expect(subject).not.toContain('undefined')
	})

	it('falls back to "unknown" when neither email nor userId is present', () => {
		const { subject } = formatAdminEmail('sign_up', { method: 'email' })
		expect(subject).toBe('New signup: user unknown')
		expect(subject).not.toContain('undefined')
	})
})

describe('trackEvent', () => {
	afterEach(() => vi.unstubAllGlobals())

	it('never sends an email address to Google Analytics', async () => {
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response())
		vi.stubGlobal('fetch', fetchMock)
		const pending: Promise<unknown>[] = []
		const env = { SESSION_SECRET: 's', GOOGLE_ANALYTICS_ID: 'G-TEST', GOOGLE_ANALYTICS_API_SECRET: 'x' }
		const context = {
			cloudflare: { env, ctx: { waitUntil: (work: Promise<unknown>) => pending.push(work) } },
		} as unknown as AppLoadContext
		const request = new Request('http://localhost/signup', { headers: { Cookie: '_ga=GA1.1.123.456' } })

		trackEvent('sign_up', { method: 'email', email: 'a@b.com', userId: 'u1' }, request, context)
		await Promise.all(pending)

		expect(fetchMock).toHaveBeenCalledOnce()
		const body = String(fetchMock.mock.calls[0][1].body)
		expect(body).toContain('"method":"email"')
		expect(body).not.toContain('a@b.com')
	})
})
