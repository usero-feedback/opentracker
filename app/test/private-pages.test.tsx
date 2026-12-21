import { renderToString } from 'react-dom/server'
import { createRoutesStub } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { Layout } from '~/root'

// Reports the page's address, and the real one draws nothing on the server
vi.mock('@usero/sdk/react', () => ({ UseroFeedbackWidget: () => <i id='usero-widget' /> }))

const rootData = {
	frontendConfig: {
		gaId: 'G-TEST',
		cfWebAnalyticsToken: 'a'.repeat(32),
		useroClientId: 'usero-client',
		environment: 'prod',
	},
	user: null,
}

/** The page's HTML as the server sends it, with every outside service set up. */
function html(id: string, path: string): string {
	const Stub = createRoutesStub([
		{
			id: 'root',
			path: '/',
			Component: () => <Layout>page</Layout>,
			HydrateFallback: () => null,
			loader: () => rootData,
			children: [{ id, path, Component: () => null }],
		},
	])
	return renderToString(<Stub initialEntries={[`/${path}`]} hydrationData={{ loaderData: { root: rootData } }} />)
}

describe('pages that could give away a reset link', () => {
	it('load no analytics and no feedback widget, unlike the others', () => {
		const scripts = /gtag-init|cf-web-analytics-init|usero-widget/g
		expect(html('routes/_.login', 'login').match(scripts)).toEqual(['gtag-init', 'cf-web-analytics-init', 'usero-widget'])
		for (const page of ['forgot-password', 'reset-password']) expect(html(`routes/_.${page}`, page)).not.toMatch(scripts)
	})
})
