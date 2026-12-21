import { beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../../workers/app'

const app = vi.hoisted(() => ({ handle: vi.fn(async () => new Response('handled')) }))
vi.mock('react-router', async original => ({
	...(await original<typeof import('react-router')>()),
	createRequestHandler: () => app.handle,
}))
// Needs workerd
vi.mock('~/live/BoardLive', () => ({ BoardLive: class {} }))
vi.mock('../../app/live/BoardLive', () => ({ BoardLive: class {} }))

beforeEach(() => app.handle.mockClear())

type WorkerRequest = Parameters<typeof worker.fetch>[0]
async function send(url: string, headers: Record<string, string>, method = 'POST'): Promise<number> {
	const request = new Request(url, { method, headers })
	const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} }
	// Node's Request stands in for workerd's, which only adds cf
	const response = await worker.fetch(request as unknown as WorkerRequest, { SESSION_SECRET: 's' } as unknown as Env, ctx)
	expect(app.handle).toHaveBeenCalledTimes(response.status === 403 ? 0 : 1)
	app.handle.mockClear()
	return response.status
}

describe('posts from another site', () => {
	const LOGIN = 'https://tracker.usero.io/login'

	it.each([
		'https://evil.example',
		'null',
		'https://tracker.usero.io.evil.example',
		'https://usero.io',
		'https://tracker.usero.io:8443',
	])('are refused before any route runs, from %s', async origin => {
		for (const path of ['/login', '/login.data', '/reset-password.data', '/signup', '/logout', '/apis', '/tracker/abc.data']) {
			for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
				expect(await send(`https://tracker.usero.io${path}`, { Origin: origin }, method)).toBe(403)
			}
		}
	})

	it.each([
		['production', LOGIN, { Origin: 'https://tracker.usero.io' }],
		[
			'the shared preview',
			'https://leantracker-preview.x.workers.dev/login',
			{ Origin: 'https://leantracker-preview.x.workers.dev' },
		],
		[
			'a pull request preview',
			'https://ab12-leantracker.x.workers.dev/login',
			{ Origin: 'https://ab12-leantracker.x.workers.dev' },
		],
		[
			'the dev server, which gets an internal Host',
			'http://localhost:5173/login',
			{ Origin: 'http://localhost:5173', Host: '127.0.0.1:60938' },
		],
		['a self-hosted copy', 'https://board.example.org/login', { Origin: 'https://board.example.org' }],
		[
			'the dev server when only the URL lacks the port',
			'http://localhost/login',
			{ Origin: 'http://localhost:5173', Host: 'localhost:5173' },
		],
		[
			'the dev tunnel',
			'http://dev.tracker.usero.io/login',
			{ Origin: 'https://dev.tracker.usero.io', Host: 'dev.tracker.usero.io' },
		],
		['something that sends no Origin', LOGIN, {}],
	])('do not include %s', async (_, url, headers) => {
		expect(await send(url, headers)).toBe(200)
	})

	it('are fine for reading, and for the API and MCP server, which take a key', async () => {
		const Origin = 'https://evil.example'
		expect(await send(LOGIN, { Origin }, 'GET')).toBe(200)
		expect(await send('https://tracker.usero.io/mcp', { Origin })).toBe(200)
		expect(await send('https://tracker.usero.io/api/projects/abc/stories', { Origin })).toBe(200)
	})
})
