import { data, type LoaderFunctionArgs } from 'react-router'
import type { BoardChanges } from '~/components/tracker/types'
import { MAX_NAMED_STORIES } from '~/live/messages'
import { loadBoardChanges } from '~/utils/board-changes.server'
import { readBoardProject } from '~/utils/board-data.server'
import { openBoard } from '~/utils/open-board.server'
import { parseStoryParam } from '~/utils/story-link'

// The stories a live message named (?id=), for a board that has the rest; ?story= is the one it has open, as in its own address.
// No id asks for the labels alone. No board uses this yet: docs/pm/tasks/performance/BIG-BOARDS-DESIGN.md, step 3
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const projectId = params.projectId
	const search = new URL(request.url).searchParams
	const ids = [...new Set(search.getAll('id'))]
	if (!projectId || ids.length > MAX_NAMED_STORIES) throw new Response('Bad request', { status: 400 })

	const { prisma, project, access } = await openBoard(request, context, projectId, prisma => readBoardProject(prisma, projectId))
	if (!project) throw new Response('Project not found', { status: 404 })

	const changes = await loadBoardChanges(prisma, { projectId, project, access }, ids, parseStoryParam(search.get('story')))
	return data<BoardChanges>(changes, { headers: { 'Cache-Control': 'no-store' } })
}
