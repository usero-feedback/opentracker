import type { LoaderFunctionArgs } from 'react-router'
import { burnupSeries, nextReleaseScope } from '~/utils/burn'
import { boardAccess, membershipOf } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { CALENDAR_SELECT, countedPoints, projectCalendar } from '~/utils/project-settings'
import { getUser } from '~/utils/session.server'

// Burnup series for the velocity view, fetched when it opens so the board loader stays light
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const projectId = params.projectId
	if (!projectId) return new Response('Project ID is required', { status: 400 })

	const prisma = getPrisma({ context })
	const user = await getUser(request, context)
	const project = await prisma.project.findUnique({
		where: { id: projectId },
		select: { isPublic: true, members: membershipOf(user?.id ?? null), estimateBugsAndChores: true, ...CALENDAR_SELECT },
	})
	if (!project || !boardAccess(project)) return new Response('Project not found', { status: 404 })

	// Estimated stories outside the icebox, plus releases for the release line
	const rows = await prisma.story.findMany({
		where: { projectId, state: { not: 'unscheduled' }, OR: [{ points: { not: null } }, { type: 'release' }] },
		select: {
			title: true,
			type: true,
			state: true,
			position: true,
			points: true,
			createdAt: true,
			acceptedAt: true,
			updatedAt: true,
		},
	})

	const counted = rows.map(row => ({ ...row, points: countedPoints(row, project) }))
	const burnup = burnupSeries(
		counted
			.filter(row => row.type !== 'release')
			.map(row => ({
				points: row.points,
				createdAt: row.createdAt,
				acceptedAt: row.state === 'accepted' ? (row.acceptedAt ?? row.updatedAt) : null,
			})),
		{ calendar: projectCalendar(project), now: new Date() },
	)
	const accepted = burnup.at(-1)?.accepted ?? 0
	const release = nextReleaseScope(
		counted.filter(row => row.state !== 'accepted'),
		accepted,
	)

	return Response.json(
		{ burnup: burnup.map(({ iteration, accepted, scope }) => ({ iteration, accepted, scope })), release },
		{ headers: { 'Cache-Control': 'private, no-store' } },
	)
}
