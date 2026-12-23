import type { ClientLoaderFunctionArgs, LoaderFunctionArgs } from 'react-router'
import { data } from 'react-router'
import { z } from 'zod'
import { boardAccess, canEdit, isMemberRole, membershipOf, type MemberRole } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { PERSON_SELECT } from '~/utils/person-name'
import { getUser } from '~/utils/session.server'
import { HISTORY_PAGE, historyEntries, type HistoryData } from '~/utils/story-events.server'
import { createTrackerDb } from '~/utils/tracker-db.server'

export type HistoryAnswer = HistoryData | { error: string }

// A failed load keeps the board: thrown, it would replace the whole page with the error page
export const clientLoader = async ({ request, serverLoader }: ClientLoaderFunctionArgs): Promise<HistoryAnswer> => {
	try {
		return await serverLoader<typeof loader>()
	} catch (error) {
		if (request.signal.aborted) throw error
		return { error: 'Not loaded' }
	}
}

const Query = z.object({
	story: z.string().min(1),
	limit: z.coerce.number().int().min(1).max(500).default(HISTORY_PAGE),
	// A tab opened before moves were recorded doesn't ask for them, and can't show one
	moves: z.literal('1').optional(),
	// A tab opened before stories could wait for each other doesn't ask for these changes, and breaks on one
	blockers: z.literal('1').optional(),
})

// One story's changes for its open card, loaded when History is expanded; the board's live reloads refresh it
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const projectId = params.projectId
	const query = Query.safeParse(Object.fromEntries(new URL(request.url).searchParams))
	if (!projectId || !query.success) throw new Response('Bad request', { status: 400 })

	const prisma = getPrisma({ context })
	const user = await getUser(request, context)
	const project = await prisma.project.findUnique({
		where: { id: projectId },
		select: { isPublic: true, members: membershipOf(user?.id ?? null) },
	})
	const access = boardAccess(project)
	if (!project || !access) throw new Response('Project not found', { status: 404 })

	const db = createTrackerDb(prisma, projectId)
	const { story: storyId, limit, moves, blockers } = query.data
	const [story, events, members] = await Promise.all([
		db.getStoryById(storyId),
		db.getStoryHistory(storyId, limit + 1, {
			moves: moves !== undefined,
			blockers: blockers !== undefined,
		}),
		prisma.projectMember.findMany({
			where: { projectId },
			select: { userId: true, role: true, user: { select: PERSON_SELECT } },
		}),
	])
	if (!story) throw new Response('Story not found', { status: 404 })

	const roles = new Map<string, MemberRole>(members.flatMap(m => (isMemberRole(m.role) ? [[m.userId, m.role] as const] : [])))
	const current = { ...story, labels: story.labels.map(l => l.name) }
	const names = new Map(members.flatMap(m => (m.user.name === null ? [] : [[m.user.email, m.user.name]])))
	const reader = { access, userId: user?.id ?? null, roles, names, canEdit: canEdit(access) }
	return data<HistoryData>({
		entries: historyEntries(events.slice(0, limit), reader, current),
		hasMore: events.length > limit,
	})
}
