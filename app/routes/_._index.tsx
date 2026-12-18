import { LoaderFunctionArgs, MetaFunction, redirect } from 'react-router'
import { GeneralErrorBoundary } from '~/components/GeneralErrorBoundary'
import { LandingPage } from '~/components/LandingPage'
import { getUser } from '~/utils/session.server'
import { feedLink, pageMeta, SITE_NAME, SITE_URL } from '~/utils/seo'

export const meta: MetaFunction = () => [
	...pageMeta({
		title: 'opentracker: open source Pivotal Tracker',
		description:
			'Pivotal Tracker shut down in April 2025. opentracker is the same board, open source: icebox, backlog, current iteration, 1/2/4/8 points and iterations planned from your velocity. Imports your Tracker CSV export. Free hosted or self-hosted.',
		path: '/',
	}),
	feedLink(),
	{
		'script:ld+json': {
			'@context': 'https://schema.org',
			'@type': 'WebSite',
			name: SITE_NAME,
			alternateName: 'open source Pivotal Tracker',
			url: `${SITE_URL}/`,
		},
	},
]

// Full page loads of / are a prerendered file; this runs for client navigations and the SSR fallback.
export async function loader({ request, context }: LoaderFunctionArgs) {
	const user = await getUser(request, context)
	if (user) return redirect('/tracker')
	return null
}

export default function Component() {
	return <LandingPage />
}

export const ErrorBoundary = GeneralErrorBoundary
