import { Link, isRouteErrorResponse, useLocation, useParams, useRouteError, useRouteLoaderData } from 'react-router'
import { Wordmark } from '~/components/Wordmark'
import { errorToString } from '~/utils/errorToString'

type RootData = { user: { id: string } | null } | undefined

function ErrorView({ withHeader }: { withHeader: boolean }) {
	const error = useRouteError()
	const { pathname } = useLocation()
	const { projectId } = useParams()
	const signedIn = Boolean(useRouteLoaderData<RootData>('root')?.user)
	const status = isRouteErrorResponse(error) ? error.status : null
	const notFound = status === 404
	// Someone on the project, so it says what they can't do and leads back to the board
	const refusal = isRouteErrorResponse(error) && status === 403 && typeof error.data === 'string' ? error.data : null
	const stack = import.meta.env.DEV && error instanceof Error ? error.stack : undefined
	// On the server handleError has already reported everything but a thrown Response; the router's own, a 405 say, hold an error
	const isReported = import.meta.env.SSR && (!isRouteErrorResponse(error) || ('error' in error && Boolean(error.error)))
	if (!notFound && refusal === null && !isReported) console.error('ErrorBoundary:', errorToString(error))

	// The same whether the id is wrong or the story is in a project that isn't theirs
	const byPivotalId = pathname.startsWith('/pivotal/')
	const title = refusal ?? (!notFound ? 'Something went wrong' : byPivotalId ? 'Story not found' : 'Page not found')
	const home = signedIn ? { to: '/tracker?list', label: 'Your projects' } : { to: '/', label: 'opentracker home' }
	const next = refusal !== null && projectId ? { to: `/tracker/${projectId}`, label: 'Back to the board' } : home

	return (
		<div className={withHeader ? 'flex min-h-screen flex-col bg-slate-950 text-slate-200' : 'text-slate-200'}>
			<title>{`${title} · opentracker`}</title>
			<meta name='robots' content='noindex' />
			{withHeader && (
				<header className='px-5 py-4 md:px-8'>
					<Link to={home.to} className='rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-500'>
						<Wordmark className='text-lg' />
					</Link>
				</header>
			)}
			<main className='flex flex-1 items-center justify-center px-5 py-24'>
				<div className='w-full max-w-sm'>
					<p className='mb-5 inline-flex h-6 items-center rounded-sm bg-slate-800 px-2 font-mono text-xs text-slate-400'>
						{status ?? 'Error'}
					</p>
					<h1 className='text-2xl font-semibold tracking-tight text-slate-50'>{title}</h1>
					{refusal === null && (
						<p className='mt-2 text-pretty text-sm leading-relaxed text-slate-400'>
							{!notFound
								? 'Reload the page, or try again in a minute.'
								: pathname.startsWith('/tracker/')
									? "This project doesn't exist, or it isn't shared with you."
									: byPivotalId
										? 'None of your projects has a story with this Pivotal id.'
										: 'Check the link and try again.'}
						</p>
					)}
					<Link
						to={next.to}
						className='mt-8 inline-flex h-10 items-center rounded-md bg-slate-100 px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950'
					>
						{next.label}
					</Link>
					{stack && (
						<pre className='mt-10 max-h-80 overflow-auto rounded-md bg-slate-900 p-4 text-xs text-slate-400'>{stack}</pre>
					)}
				</div>
			</main>
		</div>
	)
}

// Inside a layout that already has a header
export function GeneralErrorBoundary() {
	return <ErrorView withHeader={false} />
}

// The root boundary owns the whole page, so it brings its own wordmark
export function RootErrorBoundary() {
	return <ErrorView withHeader />
}
