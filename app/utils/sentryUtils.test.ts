import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'

const DSN = 'https://key@o1.ingest.sentry.io/42'
const originalConsoleError = console.error
let log: Mock<typeof console.error>
let sent: Array<{ message: string; extra: { page?: string; details?: string } }>
let utils: typeof import('./sentryUtils')

beforeEach(async () => {
	// Each test is a new isolate
	vi.resetModules()
	utils = await import('./sentryUtils')
	log = vi.fn<typeof console.error>()
	console.error = log
	vi.spyOn(console, 'log').mockImplementation(() => {})
	sent = []
	vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
		sent.push(JSON.parse(init.body))
		return new Response('{}')
	})
})

afterEach(() => {
	console.error = originalConsoleError
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

/** As the Workers runtime throws some errors: a stack without the message. */
function headless(message: string): Error {
	const error = new Error(message)
	error.stack = '    at async Object.loadLibrary (index.js:13960:16)'
	return error
}

it('sends each console.error to Sentry once, however many pages were rendered before it', () => {
	for (let render = 0; render < 5; render++) utils.forwardConsoleErrors(DSN)
	console.error('boom')
	expect(sent).toHaveLength(1)
})

it('logs the message of an error whose stack lacks it, wherever it was logged from', () => {
	utils.logErrorsInFull()
	utils.logErrorsInFull()
	console.error('REST read failed:', headless('It can never settle'))
	expect(log.mock.calls).toEqual([
		['REST read failed:', 'Error: It can never settle\n    at async Object.loadLibrary (index.js:13960:16)'],
	])
})

it('gives Sentry the stack and the page beside the message it groups by', async () => {
	await utils.sendToSentry([headless('It can never settle')], DSN, 'GET /search')
	expect(sent[0]).toMatchObject({
		message: 'It can never settle',
		extra: { page: 'GET /search', details: 'Error: It can never settle\n    at async Object.loadLibrary (index.js:13960:16)' },
	})
})

it('an error its caller sends to Sentry is logged without being sent again', () => {
	utils.logOnly('before any page')
	utils.forwardConsoleErrors(DSN)
	utils.logOnly('after one')
	expect(log).toHaveBeenCalledTimes(2)
	expect(sent).toHaveLength(0)
})

it('names the page without the token of an invite or a reset link', () => {
	const page = (path: string) => utils.pageOf(new Request(`https://tracker.usero.io${path}`))
	expect(page('/invite/s3cret')).toBe('GET /invite/[hidden]')
	expect(page('/invite/s3cret.data?x=1')).toBe('GET /invite/[hidden]')
	expect(page('/Invite/s3cret')).toBe('GET /Invite/[hidden]')
	expect(page('/%69nvite/s3cret')).toBe('GET /%69nvite/[hidden]')
	expect(page('//invite/s3cret')).toBe('GET //[hidden]')
	expect(page('/reset-password?token=s3cret')).toBe('GET /reset-password')
	expect(page('/tracker/abc/search?q=tax')).toBe('GET /tracker/abc/search')
})
