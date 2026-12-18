import { afterEach, expect, it, vi } from 'vitest'
import { forwardConsoleErrors } from './sentryUtils'

const originalConsoleError = console.error

afterEach(() => {
	console.error = originalConsoleError
	vi.unstubAllGlobals()
})

it('sends each console.error to Sentry once, however many pages were rendered before it', () => {
	const fetchMock = vi.fn(async () => new Response('{}'))
	vi.stubGlobal('fetch', fetchMock)
	console.error = vi.fn()

	for (let render = 0; render < 5; render++) forwardConsoleErrors('https://key@o1.ingest.sentry.io/42')
	console.error('boom')

	expect(fetchMock).toHaveBeenCalledTimes(1)
})
