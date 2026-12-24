import type { LoaderFunctionArgs } from 'react-router'
import { burnupSeries, nextReleaseScope } from '~/utils/burn'
import { velocityBars } from '~/utils/iterations'
import { openBoard } from '~/utils/open-board.server'
import { CALENDAR_SELECT, countedPoints, projectCalendar } from '~/utils/project-settings'

// The velocity report's bars and burnup, fetched when it opens so the board loader stays light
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

	// Estimated stories outside the icebox and not closed, releases for the release line, and every accept for the bars
	const rows = await prisma.story.findMany({
		where: {
			projectId,
			state: { notIn: ['unscheduled', 'closed'] },
			OR: [{ points: { not: null } }, { type: 'release' }, { state: 'accepted' }],
		},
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

	const calendar = projectCalendar(project)
	const now = new Date()
	const counted = rows.map(row => ({ ...row, points: countedPoints(row, project), estimated: row.points !== null }))
	const accepts = counted
		.filter(row => row.state === 'accepted')
		.map(row => ({ points: row.points, acceptedAt: row.acceptedAt ?? row.updatedAt }))
	const burnup = burnupSeries(
		counted
			.filter(row => row.type !== 'release' && row.estimated)
			.map(row => ({
				points: row.points,
				createdAt: row.createdAt,
				acceptedAt: row.state === 'accepted' ? (row.acceptedAt ?? row.updatedAt) : null,
			})),
		{ calendar, now },
	)
	const accepted = burnup.at(-1)?.accepted ?? 0
	const release = nextReleaseScope(
		counted.filter(row => row.state !== 'accepted'),
		accepted,
	)

	return Response.json(
		{
			bars: velocityBars(accepts, calendar, now),
			burnup: burnup.map(({ iteration, accepted, scope }) => ({ iteration, accepted, scope })),
			release,
		},
		{ headers: { 'Cache-Control': 'private, no-store' } },
	)
}
