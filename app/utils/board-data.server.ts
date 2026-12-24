import type { PrismaClient } from '@prisma/client'
import type { BoardTotals, LinkedFields } from '~/components/tracker/types'
import { visitorView } from '~/github/visitors.server'
import { storiesFor } from './agent-presence'
import type { BoardAccess } from './board-access'
import { boardStory, descriptionOf } from './board-story'
import { sendClosedApart, type StoryBlocker } from './blockers'
import { withBlockers } from './blockers.server'
import {
	acceptedPointsByIteration,
	iterationEndDate,
	iterationNumberAt,
	iterationStartDate,
	reportedIterations,
	type IterationCalendar,
} from './iterations'
import { CALENDAR_SELECT, countedPoints } from './project-settings'
import { boardVelocity } from './projected-dates.server'
import type { Story } from './tracker-db.server'

// What the board and /changed both do, so nobody gets a story from one that looks different, or says more, than from the other

/** For openBoard. */
export function readBoardProject(prisma: PrismaClient, projectId: string) {
	return prisma.project.findUnique({
		where: { id: projectId },
		select: {
			name: true,
			velocity: true,
			velocityOverride: true,
			velocityWindow: true,
			pointScale: true,
			estimateBugsAndChores: true,
			isPublic: true,
			nextStoryNumber: true,
			pivotalIdsFrom: true,
			...CALENDAR_SELECT,
		},
	})
}

export type BoardProject = NonNullable<Awaited<ReturnType<typeof readBoardProject>>>

/** The stories with the points this project counts: bugs and chores have none unless it estimates them. */
export function counted<T extends { type: string; points: number | null }>(
	stories: readonly T[],
	project: Pick<BoardProject, 'estimateBugsAndChores'>,
): T[] {
	return stories.map(story => ({ ...story, points: countedPoints(story, project) }))
}

/** Makes the cards this person gets, out of any of `all`. */
export async function cardMaker(
	prisma: PrismaClient,
	{ projectId, project, access }: { projectId: string; project: BoardProject; access: BoardAccess },
	all: readonly Story[],
	blockers: ReadonlyMap<string, StoryBlocker[]>,
) {
	const forVisitor = access === 'public' ? await visitorView(prisma, projectId, all) : null
	return (stories: readonly Story[]) => {
		const visible = withBlockers(storiesFor(access, counted(stories, project)), blockers).map(story =>
			sendClosedApart(boardStory(story)),
		)
		return forVisitor ? visible.map(forVisitor) : visible
	}
}

/** What a board shows of all the stories its project ever accepted, from their counted points. */
export function boardTotals(
	project: BoardProject,
	accepted: ReadonlyArray<{ points: number | null; acceptedAt: Date }>,
	calendar: IterationCalendar,
	now: Date,
): BoardTotals {
	const currentIteration = iterationNumberAt(calendar, now)
	const { computed, velocity } = boardVelocity(project, accepted, calendar, now)
	// One bar per iteration from the first accept to the current one, empty iterations included
	const byIteration = acceptedPointsByIteration(accepted, calendar)
	const firstIteration = Math.min(currentIteration, ...byIteration.keys())
	const reported = accepted.length > 0 ? reportedIterations(firstIteration, currentIteration) : []
	return {
		doneCount: accepted.length,
		velocity,
		computedVelocity: computed,
		velocityData: reported.map(iteration => ({
			iteration,
			points: byIteration.get(iteration) ?? 0,
			startDate: iterationStartDate(calendar, iteration),
			endDate: iterationEndDate(calendar, iteration),
		})),
	}
}

/** What a board says of the story in ?story=; `card` is that story when none of the board's lists has it. */
export function linkedFields(linked: Story | undefined, card: LinkedFields['linkedStory'] = null): LinkedFields {
	return {
		linkedNumber: linked?.number ?? null,
		openDescription: linked ? descriptionOf(linked) : null,
		linkedStory: card?.state === 'closed' ? null : card,
		closedStory: card?.state === 'closed' ? card : null,
	}
}
