import type { ClientLoaderFunctionArgs, LoaderFunctionArgs } from 'react-router'
import { checkRateLimit } from '~/mcp/rateLimit'
import { openBoard } from '~/utils/open-board.server'
import { clientIp } from '~/utils/rateLimit.server'
import { searchStories, type SearchPage } from '~/utils/story-search.server'

/** The most rows the board draws; Pivotal stopped at 500. */
const ROWS = 200
// A search can read the whole project, and anyone can search a public board
const SEARCHES_PER_MINUTE = 60

/** The query comes back with the answer, so an old answer is never shown for a newer search. */
export type FoundStories = { query: string } & (FoundPage | { error: string })

/** near is missing from a server from before there were guesses. */
type FoundPage = Omit<SearchPage, 'near'> & Partial<Pick<SearchPage, 'near'>>

const queryIn = (request: Request) => new URL(request.url).searchParams.get('q')?.trim() ?? ''

// A failed search keeps the board: thrown, it would replace the whole page with the error page
export const clientLoader = async ({ request, serverLoader }: ClientLoaderFunctionArgs): Promise<FoundStories> => {
	try {
		return await serverLoader<typeof loader>()
	} catch (error) {
		if (request.signal.aborted) throw error
		return { query: queryIn(request), error: 'The search did not work. Try again.' }
	}
}

export const loader = async ({ params, request, context }: LoaderFunctionArgs): Promise<FoundStories> => {
	const projectId = params.projectId
	const query = queryIn(request)
	if (!projectId || query === '') throw new Response('Bad request', { status: 400 })

	const { prisma, user, access } = await openBoard(request, context, projectId, prisma =>
		prisma.project.findUnique({ where: { id: projectId }, select: { isPublic: true } }),
	)
	if (!access) throw new Response('Project not found', { status: 404 })

	const limit = checkRateLimit(`search:${user?.id ?? clientIp(request)}`, SEARCHES_PER_MINUTE)
	if (!limit.allowed) return { query, error: `Too many searches. Try again in ${limit.retryAfterSeconds}s.` }

	// A tab opened before stories could close doesn't ask for them, and would break drawing one
	const { searchParams } = new URL(request.url)
	const filter = searchParams.has('closed') ? undefined : { state: { not: 'closed' } }
	// Several more queries, so only for a page that shows them
	const nearLimit = searchParams.has('near') ? ROWS : 0
	const who = { access, userId: user?.id ?? null }
	const { ok, ...answer } = await searchStories(prisma, projectId, query, who, { filter, limit: ROWS, nearLimit })
	return { query, ...answer }
}

// Asked once per search: a board reload would repeat it, even after the search is cleared
export const shouldRevalidate = () => false
