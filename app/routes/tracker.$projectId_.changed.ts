import type { HeadersFunction, LoaderFunctionArgs } from 'react-router'
import type { BoardChanges } from '~/components/tracker/types'
import { MAX_NAMED_STORIES } from '~/live/messages'
import { servesPatches } from '~/live/patching'
import { loadBoardChanges } from '~/utils/board-changes.server'
import { readBoardProject } from '~/utils/board-data.server'
import { openBoard } from '~/utils/open-board.server'
import { parseStoryParam } from '~/utils/story-link'

// The stories a live message named (?id=), for a board that has the rest; ?story= is the one it has open, as in its own address.
// No id asks for the labels alone. Boards ask only with PATCH_BOARDS on: docs/PERFORMANCE.md, "Live updates"
// Asked for as changed.data?_routes=… (fetch-changes.ts), so its dates arrive as dates
export const headers: HeadersFunction = () => ({ 'Cache-Control': 'no-store' })

export const loader = async ({ params, request, context }: LoaderFunctionArgs): Promise<BoardChanges> => {
	const projectId = params.projectId
	if (!projectId || !servesPatches(projectId)) throw new Response('Not found', { status: 404 })
	const search = new URL(request.url).searchParams
	const ids = [...new Set(search.getAll('id'))]
	if (ids.length > MAX_NAMED_STORIES) throw new Response('Bad request', { status: 400 })

	const { prisma, user, project, access } = await openBoard(request, context, projectId, prisma =>
		readBoardProject(prisma, projectId),
	)
	if (!project) throw new Response('Project not found', { status: 404 })

	const changes = await loadBoardChanges(prisma, { projectId, project, access }, ids, parseStoryParam(search.get('story')))
	// As the board says it: the public's board names nobody
	const userId = user && access !== 'public' ? user.id : null
	return { ...changes, reader: { access, userId, signedIn: user !== null } }
}
