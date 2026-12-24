import type { LoaderFunctionArgs } from 'react-router'
import { DESCRIPTIONS_PER_REQUEST } from '~/live/descriptions'
import { openBoard } from '~/utils/open-board.server'
import { createTrackerDb } from '~/utils/tracker-db.server'

// Descriptions for cards already on a board, which is sent without them. Ids of stories elsewhere are left out of the answer
export const loader = async ({ params, request, context }: LoaderFunctionArgs): Promise<Response> => {
	const projectId = params.projectId
	const ids = [...new Set(new URL(request.url).searchParams.getAll('story'))]
	if (!projectId || ids.length === 0 || ids.length > DESCRIPTIONS_PER_REQUEST) throw new Response('Bad request', { status: 400 })

	const { prisma, access } = await openBoard(request, context, projectId, prisma =>
		prisma.project.findUnique({ where: { id: projectId }, select: { isPublic: true } }),
	)
	if (!access) throw new Response('Project not found', { status: 404 })

	const descriptions = await createTrackerDb(prisma, projectId).getDescriptions(ids)
	return Response.json({ descriptions }, { headers: { 'Cache-Control': 'no-store' } })
}
