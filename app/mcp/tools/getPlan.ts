import { z } from 'zod'
import { openBlockers } from '~/utils/blockers'
import { storyBlockers } from '~/utils/blockers.server'
import { deadlineArg } from '~/utils/deadline'
import { readChunks } from '~/utils/id-chunks'
import { daysLate, planIterations, projectedDates, type IterationGroup } from '~/utils/iteration-planning'
import { currentLength, iterationEndDate, iterationNumberAt, iterationStartDate } from '~/utils/iterations'
import { OWNERS_INCLUDE } from '~/utils/owners.server'
import { isEstimable } from '~/utils/project-settings'
import { loadPlan, projectedDay } from '~/utils/projected-dates.server'
import { clip, projectIdArg, requireProjectAccess } from '../access'
import { defineTool, type McpContext } from '../types'
import { LIST_STORIES_MAX_LIMIT } from './listStories'

const DEFAULT_FUTURE_ITERATIONS = 4
const MAX_FUTURE_ITERATIONS = 26
// Caps for the whole answer, so a big project still fits in an agent's context
const MAX_STORIES = 100
// With futureIterations left out: unestimated stories take no room, so hundreds can share the current iteration
const DEFAULT_MAX_STORIES = 40
const MAX_RELEASES = 25
const MAX_UNESTIMATED = 10
const TEXT_MAX = 120

type PlanStory = Awaited<ReturnType<typeof loadPlan>>['stories'][number]
type Iteration = IterationGroup<PlanStory>

/** What the plan shows of a story but doesn't need to compute, for the few it lists. */
async function storyDetails(ctx: McpContext, ids: string[]) {
	const unique = [...new Set(ids)]
	const [rows, blockers] = await Promise.all([
		readChunks(unique, chunk =>
			ctx.prisma.story.findMany({
				where: { id: { in: chunk } },
				select: { id: true, title: true, blockedReason: true, deadline: true, owners: OWNERS_INCLUDE },
			}),
		),
		storyBlockers(ctx.prisma, unique),
	])
	return new Map(
		rows.map(row => {
			const open = openBlockers({ blockers: blockers.get(row.id) })
			return [row.id, { ...row, title: clip(row.title, TEXT_MAX), blockedBy: open.map(({ id, number }) => ({ id, number })) }]
		}),
	)
}

export const getPlan = defineTool({
	name: 'get_plan',
	description: `The plan the board shows: the current iteration and the ones after it, filled from the backlog in board order at the current velocity, with every open release against its deadline. Use it for "will this release make its deadline, and what should move?". velocity is the one the board plans with (set by hand, or the average of recent iterations). Each iteration has startDate and endDate (YYYY-MM-DD, both included), capacity (the velocity), points planned, storyCount and its stories in board order; points include acceptedPoints, already accepted in the current iteration, whose stories are not listed. points can pass capacity: work in progress always stays in the current iteration, and a story bigger than the velocity gets an iteration of its own. Blocked stories are planned like any other; blockedReason is a typed note, and blockedBy the stories (id and number) it waits for that are not accepted or closed yet, which may stand below it in the plan. releases are in board order, however far out: projectedDate is the same as in list_stories, late and daysLate compare it with deadline and are null when either is missing or the deadline is not a real date (such as 2026-02-31); a release in the icebox (state unscheduled) has no projectedDate until it is scheduled, and accepted ones are left out. unestimated counts the stories in the plan that still need points; the plan gives them no room, so dates after them are optimistic. A release waits for every story above it: to bring a late one in, reorder_story moves the stories it doesn't need below it (afterStoryId = the release's id) or into the icebox, and update_story gives points or changes the release's deadline; then call get_plan again for the new dates. move_story is not for this: it sends a story to another project. To save room the answer lists at most ${DEFAULT_MAX_STORIES} stories (${MAX_STORIES} when you pass futureIterations), ${MAX_RELEASES} releases and ${MAX_UNESTIMATED} unestimated stories; notShown says which of those were left out and how to read them, and is empty when none were. A title or blockedReason over ${TEXT_MAX} characters is cut and ends in "…"; get_story has it whole.`,
	inputSchema: {
		projectId: projectIdArg,
		futureIterations: z
			.number()
			.int()
			.min(0)
			.max(MAX_FUTURE_ITERATIONS)
			.optional()
			.describe(
				`How many iterations after the current one to return, ${DEFAULT_FUTURE_ITERATIONS} if left out. Passing it also lists up to ${MAX_STORIES} stories instead of ${DEFAULT_MAX_STORIES}.`,
			),
	},
	readOnly: true,
	handler: async ({ projectId, futureIterations }, ctx) => {
		const access = await requireProjectAccess(ctx, projectId, 'read')
		if (!access.ok) return { error: access.error }

		const [{ stories, accepted, options }, iceboxReleases] = await Promise.all([
			loadPlan(ctx.prisma, projectId),
			ctx.prisma.story.findMany({
				where: { projectId, state: 'unscheduled', type: 'release' },
				orderBy: [{ position: 'asc' }, { number: 'asc' }],
				select: { id: true, number: true, state: true },
			}),
		])
		const { velocity, calendar, now } = options
		const iterations = planIterations(stories, accepted, options)
		const dates = projectedDates(iterations)
		const planned = iterations.flatMap(iteration => iteration.stories)

		// The board draws no iteration when there is nothing in it
		const number = iterationNumberAt(calendar, now)
		const current: Iteration = iterations[0] ?? {
			index: number,
			startDate: iterationStartDate(calendar, number),
			endDate: iterationEndDate(calendar, number),
			isCurrent: true,
			stories: [],
			totalPoints: 0,
			acceptedPoints: 0,
		}
		const future = iterations.slice(1, 1 + (futureIterations ?? DEFAULT_FUTURE_ITERATIONS))
		const hiddenIterations = Math.max(0, iterations.length - 1) - future.length

		const inIterations = [current, ...future].flatMap(iteration => iteration.stories)
		const listed = inIterations.slice(0, futureIterations === undefined ? DEFAULT_MAX_STORIES : MAX_STORIES)
		const releases = [...planned.filter(s => s.type === 'release'), ...iceboxReleases]
		const listedReleases = releases.slice(0, MAX_RELEASES)
		const unestimated = planned.filter(s => s.points === null && isEstimable(s.type, access.project))
		const listedUnestimated = unestimated.slice(0, MAX_UNESTIMATED)
		const details = await storyDetails(
			ctx,
			[...listed, ...listedReleases, ...listedUnestimated].map(s => s.id),
		)

		const listedIds = new Set(listed.map(s => s.id))
		const serializeIteration = (iteration: Iteration) => ({
			number: iteration.index,
			startDate: projectedDay(iteration.startDate),
			endDate: projectedDay(iteration.endDate),
			capacity: velocity,
			points: iteration.totalPoints,
			acceptedPoints: iteration.acceptedPoints,
			storyCount: iteration.stories.length,
			stories: iteration.stories.flatMap(({ id, number, type, state, points }) => {
				const story = listedIds.has(id) ? details.get(id) : undefined
				if (!story) return []
				const owners = story.owners.map(o => o.user.email)
				const blockedReason = clip(story.blockedReason, TEXT_MAX)
				return [{ id, number, title: story.title, type, state, points, owners, blockedReason, blockedBy: story.blockedBy }]
			}),
		})

		const notShown: string[] = []
		if (hiddenIterations > 0) {
			notShown.push(`Later iterations: ${hiddenIterations}. futureIterations takes up to ${MAX_FUTURE_ITERATIONS}.`)
		}
		if (listed.length < planned.length) {
			// What is listed is the top of the board, so list_stories carries on from there
			notShown.push(
				`Stories in the plan: ${planned.length - listed.length} of ${planned.length}. Read on in the same order with list_stories, offset ${listed.length}, limit up to ${LIST_STORIES_MAX_LIMIT}.`,
			)
		}
		if (listedReleases.length < releases.length) {
			notShown.push(
				`Releases: ${releases.length - listedReleases.length} of ${releases.length}. Read on with list_stories, type "release", offset ${listedReleases.length}.`,
			)
		}
		if (listedUnestimated.length < unestimated.length) {
			const types = access.project.estimateBugsAndChores ? 'features, bugs and chores' : 'features'
			notShown.push(
				`Unestimated stories: ${unestimated.length - listedUnestimated.length} of ${unestimated.length}. The rest are the ${types} with points null in list_stories, leaving out state unscheduled: the icebox is not in the plan.`,
			)
		}

		return {
			ok: {
				velocity,
				iterationLengthDays: currentLength(calendar),
				currentIteration: serializeIteration(current),
				futureIterations: future.map(serializeIteration),
				releases: listedReleases.flatMap(({ id, number, state }) => {
					const story = details.get(id)
					if (!story) return []
					const { title, deadline } = story
					const projected = dates.get(id)
					// Older versions saved deadlines that are no real date, and nothing is late against those
					const due = deadlineArg.safeParse(deadline)
					const days = projected && due.success ? daysLate(projected, due.data) : null
					return [
						{
							id,
							number,
							title,
							state,
							deadline,
							projectedDate: projectedDay(projected),
							late: days === null ? null : days > 0,
							daysLate: days,
						},
					]
				}),
				unestimated: {
					count: unestimated.length,
					stories: listedUnestimated.flatMap(({ id, number, type }) => {
						const story = details.get(id)
						return story ? [{ id, number, title: story.title, type }] : []
					}),
				},
				notShown,
			},
		}
	},
})
