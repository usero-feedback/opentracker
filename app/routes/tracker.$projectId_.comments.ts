import type { ClientLoaderFunctionArgs, LoaderFunctionArgs } from 'react-router'
import { data } from 'react-router'
import { toast } from '~/hooks/use-toast'
import { boardAccess, membershipOf, seesNames } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { getUser } from '~/utils/session.server'
import { createTrackerDb, type Comment } from '~/utils/tracker-db.server'

export type CommentsData = { comments: Comment[] } | { error: string }

// One story's comments for its open card. A loader, not a board action: an action that lands cancels an earlier save's reload
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const projectId = params.projectId
	const storyId = new URL(request.url).searchParams.get('story')
	if (!projectId || !storyId) throw new Response('Bad request', { status: 400 })

	const prisma = getPrisma({ context })
	const user = await getUser(request, context)
	const project = await prisma.project.findUnique({
		where: { id: projectId },
		select: { isPublic: true, members: membershipOf(user?.id ?? null) },
	})
	const access = boardAccess(project)
	if (!access) throw new Response('Project not found', { status: 404 })

	const comments = await createTrackerDb(prisma, projectId).getStoryComments(storyId)
	return data({ comments: seesNames(access) ? comments : comments.map(c => ({ ...c, author: null })) })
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
