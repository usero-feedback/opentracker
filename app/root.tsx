import { useEffect, type ReactNode } from 'react'
import {
	Links,
	LinksFunction,
	Meta,
	Outlet,
	Scripts,
	ScrollRestoration,
	type ShouldRevalidateFunctionArgs,
	useLoaderData,
	useMatches,
	useRouteLoaderData,
} from 'react-router'
import { HOME_REDIRECT_SCRIPT } from '~/utils/signedInHint'

import { Route } from '.react-router/types/app/routes/+types/_'
import { userTest } from '@usero/sdk/plugins/user-test'
import { UseroFeedbackWidget } from '@usero/sdk/react'
import { CloudflareWebAnalytics } from '~/components/CloudflareWebAnalytics'
import { RootErrorBoundary } from '~/components/GeneralErrorBoundary'
import { GoogleAnalytics } from '~/components/GoogleAnalytics'
import { Toaster } from '~/components/ui/toaster'
import { sentComments } from '~/components/tracker/sent-comments'
import { earlyBoards } from '~/live/early-boards'
import { clearUserId, setUserId } from '~/utils/analytics'
import { buildFrontendConfig } from '~/utils/frontendConfig'
import { asPerson, getUser } from '~/utils/session.server'
import interFont from './fonts/inter-latin-roman.woff2?url'
import './app.css'

// Records Usero user test sessions; idle unless the page was opened from a test link
const useroPlugins = [userTest()]

const PRIVATE_ROUTES = ['routes/_.forgot-password', 'routes/_.reset-password']

export async function loader({ context, request }: Route.LoaderArgs) {
	const frontendConfig = buildFrontendConfig(context.cloudflare.env)
	const user = await getUser(request, context)
	return {
		frontendConfig,
		user: user && (await asPerson(user, context)),
	}
}

// A board reloading or saving never changes who is signed in, and a failure here would replace the board with the error page
export const shouldRevalidate = ({
	currentUrl,
	nextUrl,
	formAction,
	actionStatus,
	defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) => {
	// Nothing was saved. React Router's own default says so too, but not to a route with this export
	if (actionStatus !== undefined && actionStatus >= 400) return false
	// Nor does going between the projects page and a board, which would wait for the answer
	const isTracker = (url: URL) => /^\/tracker(\/[^/]+)?$/.test(url.pathname)
	if (formAction === undefined && isTracker(currentUrl) && isTracker(nextUrl)) return false
	const onBoard = /^\/tracker\/[^/]+$/.test(currentUrl.pathname) && currentUrl.pathname === nextUrl.pathname
	const bySelf = formAction === undefined || new URL(formAction, currentUrl).pathname === currentUrl.pathname
	return onBoard && bySelf ? false : defaultShouldRevalidate
}

export const links: LinksFunction = () => [
	{ rel: 'preload', href: interFont, as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
]

// Wraps both the page and the error boundary, so error pages get the same head, CSS and scripts
export function Layout({ children }: { children: ReactNode }) {
	const data = useRouteLoaderData<typeof loader>('root')
	const matches = useMatches()
	// The home page is a static file, so the signed-in redirect has to happen in the browser.
	const isHome = matches.some(match => match.id === 'routes/_._index')
	// Nothing that reports the address of these pages runs on them
	const isPrivate = matches.some(match => PRIVATE_ROUTES.includes(match.id))
	const frontendConfig = data?.frontendConfig

	// Lets e2e tests wait for React to attach handlers instead of sleeping
	useEffect(() => {
		document.documentElement.dataset.hydrated = 'true'
	}, [])

	return (
		<html lang='en'>
			<head>
				<meta charSet='utf-8' />
				<meta name='viewport' content='width=device-width, initial-scale=1' />
				<meta name='theme-color' content='#0a0a0b' />
				{isHome && <script id='home-signed-in-redirect' dangerouslySetInnerHTML={{ __html: HOME_REDIRECT_SCRIPT }} />}
				<Meta />
				<Links />
				<link rel='manifest' href='/resources/manifest.json?v=2' />
				<link rel='icon' href='/icons/favicon.svg?v=2' type='image/svg+xml' />
				<link rel='icon' href='/icons/favicon-96x96.png?v=2' sizes='96x96' type='image/png' />
				<link rel='apple-touch-icon' href='/icons/apple-touch-icon.png?v=2' sizes='180x180' />
				{!isPrivate && frontendConfig?.gaId && <GoogleAnalytics gaId={frontendConfig.gaId} />}
				{!isPrivate && frontendConfig?.cfWebAnalyticsToken && (
					<CloudflareWebAnalytics token={frontendConfig.cfWebAnalyticsToken} />
				)}
			</head>
			<body className='min-h-screen bg-slate-950'>
				{children}
				<ScrollRestoration />
				<Toaster />
				<Scripts />
				{!isPrivate && frontendConfig?.useroClientId && (
					<UseroFeedbackWidget
						clientId={frontendConfig.useroClientId}
						environment={frontendConfig.environment}
						plugins={useroPlugins}
						user={data?.user ? { id: data.user.id, email: data.user.email } : null}
					/>
				)}
			</body>
		</html>
	)
}

export default function App() {
	const data = useLoaderData<typeof loader>()

	useEffect(() => {
		const person = data.user?.id ?? null
		earlyBoards.signedInAs(person)
		sentComments.signedInAs(person)
	}, [data.user?.id])

	// Set Google Analytics user ID when user is logged in
	useEffect(() => {
		if (data.user) {
			setUserId(data.user.id)
		} else {
			clearUserId()
		}
	}, [data.user])

	return <Outlet />
}

export const ErrorBoundary = RootErrorBoundary
