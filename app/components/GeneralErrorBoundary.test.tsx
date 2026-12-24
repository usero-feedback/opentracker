import { renderToString } from 'react-dom/server'
import { createStaticHandler, createStaticRouter, data, StaticRouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { GeneralErrorBoundary } from './GeneralErrorBoundary'

afterEach(() => vi.restoreAllMocks())

/** Renders a page on the server whose loader throws this; what it logged. */
async function loggedFor(thrown: unknown, request = new Request('https://tracker.usero.io/')): Promise<unknown[][]> {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {})
	const routes = [
		{
			path: '/',
			loader: () => {
				throw thrown
			},
			element: null,
			ErrorBoundary: GeneralErrorBoundary,
		},
	]
	const { query, dataRoutes } = createStaticHandler(routes)
	const context = await query(request)
	if (context instanceof Response) throw new Error('Expected a page')
	const html = renderToString(<StaticRouterProvider router={createStaticRouter(dataRoutes, context)} context={context} />)
	expect(html).toContain('Something went wrong')
	return log.mock.calls
}

it('leaves an error the server has already reported alone', async () => {
	expect(await loggedFor(new Error('D1 is down'))).toEqual([])
})

it('still reports a thrown Response, which nothing else does', async () => {
	expect(await loggedFor(data('Busy', { status: 503 }))).toHaveLength(1)
})

it("leaves the router's own refusal alone, which the server has reported too", async () => {
	expect(await loggedFor(null, new Request('https://tracker.usero.io/', { method: 'POST' }))).toEqual([])
})
