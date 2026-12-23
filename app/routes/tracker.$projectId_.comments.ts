import type { ClientLoaderFunctionArgs, LoaderFunctionArgs } from 'react-router'
import { data } from 'react-router'
import { toast } from '~/hooks/use-toast'
import { seesNames } from '~/utils/board-access'
import { openBoard } from '~/utils/open-board.server'
import { createTrackerDb, type Comment } from '~/utils/tracker-db.server'

export type CommentsData = { comments: Comment[] } | { error: string }

// One story's comments for its open card. A loader, not a board action: an action that lands cancels an earlier save's reload
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const projectId = params.projectId
	const storyId = new URL(request.url).searchParams.get('story')
	if (!projectId || !storyId) throw new Response('Bad request', { status: 400 })

	const { prisma, access } = await openBoard(request, context, projectId, prisma =>
		prisma.project.findUnique({ where: { id: projectId }, select: { isPublic: true } }),
	)
	if (!access) throw new Response('Project not found', { status: 404 })

	return data({ comments: await createTrackerDb(prisma, projectId).getStoryComments(storyId, { isPublic: !seesNames(access) }) })
}

// A failed load says so in a toast; thrown, it would replace the whole board with the error page
export const clientLoader = async ({ request, serverLoader }: ClientLoaderFunctionArgs): Promise<CommentsData> => {
	try {
		return await serverLoader<typeof loader>()
	} catch (error) {
		if (request.signal.aborted) throw error
		// A refresh of comments already shown tries again by itself
		if (!new URL(request.url).searchParams.has('refresh'))
			toast({ title: 'Error', description: 'Something went wrong', variant: 'destructive' })
		return { error: 'Something went wrong' }
	}
}

// The open card asks again when the board counts more comments, so a board reload never loads them for nothing
export const shouldRevalidate = () => false
