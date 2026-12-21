import type { ClientLoaderFunctionArgs, LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { boardAccess, membershipOf } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { pivotalIdArg } from '~/utils/pivotal-id'
import { storyIdsFor } from '~/utils/pivotal-id.server'
import { getUser } from '~/utils/session.server'

export interface FoundStory {
	id: string
	number: number
	title: string
	state: string
}

/** The id asked for comes back with the answer, so an old answer is never shown for a newer search. */
export interface FoundStories {
	id: string
	stories: FoundStory[]
}

const Query = z.object({ id: pivotalIdArg })

// A failed search keeps the board: thrown, it would replace the whole page with the error page
export const clientLoader = async ({ request, serverLoader }: ClientLoaderFunctionArgs): Promise<FoundStories> => {
	try {
		return await serverLoader<typeof loader>()
	} catch (error) {
		if (request.signal.aborted) throw error
		return { id: '', stories: [] }
	}
}

// The stories an id names, wherever they are: the board itself never loads work accepted in earlier iterations
export const loader = async ({ params, request, context }: LoaderFunctionArgs): Promise<FoundStories> => {
	const projectId = params.projectId
	const query = Query.safeParse(Object.fromEntries(new URL(request.url).searchParams))
	if (!projectId || !query.success) throw new Response('Bad request', { status: 400 })

	const prisma = getPrisma({ context })
	const user = await getUser(request, context)
	const project = await prisma.project.findUnique({
		where: { id: projectId },
		select: { isPublic: true, members: membershipOf(user?.id ?? null) },
	})
	if (!boardAccess(project)) throw new Response('Project not found', { status: 404 })

	const ids = await storyIdsFor(prisma, projectId, query.data.id)
	const stories = await prisma.story.findMany({
		where: { projectId, id: { in: ids } },
		select: { id: true, number: true, title: true, state: true },
	})
	return { id: query.data.id, stories: stories.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) }
}

// Asked once per search: a board reload would repeat it, even after the search is cleared
export const shouldRevalidate = () => false
