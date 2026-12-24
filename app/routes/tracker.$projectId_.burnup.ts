import type { LoaderFunctionArgs } from 'react-router'
import { burnupSeries, nextReleaseScope } from '~/utils/burn'
import { openBoard } from '~/utils/open-board.server'
import { CALENDAR_SELECT, countedPoints, projectCalendar } from '~/utils/project-settings'

// Burnup series for the velocity view, fetched when it opens so the board loader stays light
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const projectId = params.projectId
	if (!projectId) return new Response('Project ID is required', { status: 400 })

	const { prisma, project } = await openBoard(request, context, projectId, prisma =>
		prisma.project.findUnique({
			where: { id: projectId },
			select: { isPublic: true, estimateBugsAndChores: true, ...CALENDAR_SELECT },
		}),
	)
	if (!project) return new Response('Project not found', { status: 404 })

	// Estimated stories outside the icebox and not closed, plus releases for the release line
	const rows = await prisma.story.findMany({
		where: { projectId, state: { notIn: ['unscheduled', 'closed'] }, OR: [{ points: { not: null } }, { type: 'release' }] },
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
