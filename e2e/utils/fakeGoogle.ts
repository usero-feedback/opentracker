import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

// One port above the dev server's; playwright.config.ts points the dev server here
const PORT = Number(process.env.E2E_PORT ?? '5188') + 1
export const FAKE_GOOGLE_ORIGIN = `http://localhost:${PORT}`

// A deployed copy never uses the fake; E2E_GOOGLE=off runs the dev server without Google at all
export const GOOGLE_ON = process.env.E2E_GOOGLE !== 'off' && process.env.PLAYWRIGHT_BASE_URL === undefined

export interface FakePerson {
	sub: string
	email: string
	/** The Google Workspace domain; without one, Google does not vouch for an address outside gmail.com */
	hd?: string
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** Stands in for Google's sign-in page and token endpoint. next() says who picks their account, or that they cancel. */
export async function startFakeGoogle() {
	let next: FakePerson | 'cancel' = 'cancel'
	const codes = new Map<string, { person: FakePerson; query: URLSearchParams }>()

	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? '/', FAKE_GOOGLE_ORIGIN)
		if (url.pathname === '/auth') {
			const back = new URL(url.searchParams.get('redirect_uri') ?? '')
			back.searchParams.set('state', url.searchParams.get('state') ?? '')
			if (next === 'cancel') {
				back.searchParams.set('error', 'access_denied')
			} else {
				const code = randomUUID()
				codes.set(code, { person: next, query: url.searchParams })
				back.searchParams.set('code', code)
			}
			response.writeHead(302, { Location: back.href }).end()
			return
		}

		let body = ''
		for await (const chunk of request) body += String(chunk)
		const form = new URLSearchParams(body)
		const issued = codes.get(form.get('code') ?? '')
		codes.delete(form.get('code') ?? '')
		const challenge = createHash('sha256')
			.update(form.get('code_verifier') ?? '')
			.digest('base64url')
		const genuine =
			issued !== undefined &&
			challenge === issued.query.get('code_challenge') &&
			form.get('redirect_uri') === issued.query.get('redirect_uri') &&
			form.get('client_id') === 'fake-id' &&
			form.get('client_secret') === 'fake-secret'
		response.setHeader('Content-Type', 'application/json')
		if (!genuine) {
			response.writeHead(400).end(JSON.stringify({ error: 'invalid_grant' }))
			return
		}
		const claims = {
			iss: 'https://accounts.google.com',
			aud: 'fake-id',
			exp: Math.floor(Date.now() / 1000) + 3600,
			nonce: issued.query.get('nonce'),
			email_verified: true,
			...issued.person,
		}
		response.end(JSON.stringify({ id_token: `${encode({ alg: 'none' })}.${encode(claims)}.unsigned` }))
	})
	await new Promise<void>((resolve, reject) => server.once('error', reject).listen(PORT, resolve))

	return {
		next: (person: FakePerson | 'cancel') => {
			next = person
		},
		stop: () => new Promise<void>(resolve => server.close(() => resolve())),
	}
}
