import type { PrismaClient } from '@prisma/client'
import { carryPrivateRepo } from '~/github/repos.server'
import { projectChanged } from '~/live/notify.server'
import { queueWebhook } from '~/webhooks/queue.server'
import { blockerRemoved, storiesWaitingFor } from './blockers.server'
import { iterationNumberAt } from './iterations'
import { listMembers } from './members.server'
import { importedPivotalId } from './pivotal-id'
import { canOwnStories } from './owners'
import { replaceOwners } from './owners.server'
import { CALENDAR_SELECT, projectCalendar } from './project-settings'
import { applyStoryState } from './story-state'
import { recordRemovals, recordStoryEvents, type Actor, type StoryChange } from './story-events.server'
import { movePrefix, storedMove } from './story-moves'
import { createWithRetry, reserveStoryNumber } from './story-number'
import { createTrackerDb, type Label, type Story, type StoryState } from './tracker-db.server'

type InProgressState = Extract<StoryState, 'started' | 'finished' | 'delivered' | 'rejected'>

export type MovePlacement =
	| { column: 'icebox' }
	| { column: 'current'; state: InProgressState }
	| { column: 'done'; acceptedAt: Date }
	| { column: 'closed' }

/** Work in flight keeps its state, accepted and closed stories stay so, everything else is re-planned from the icebox. */
export function movePlacement(story: { state: StoryState; acceptedAt: Date | null }, now = new Date()): MovePlacement {
	switch (story.state) {
		case 'accepted':
			return { column: 'done', acceptedAt: story.acceptedAt ?? now }
		case 'started':
		case 'finished':
		case 'delivered':
		case 'rejected':
			return { column: 'current', state: story.state }
		case 'unscheduled':
		case 'unstarted':
			return { column: 'icebox' }
		case 'closed':
			return { column: 'closed' }
	}
	story.state satisfies never
	return { column: 'icebox' }
}

/** Label ids in the target project for these names, creating any that are missing with the source colour. */
async function labelsInTarget(prisma: PrismaClient, projectId: string, labels: Label[]): Promise<string[]> {
	if (labels.length === 0) return []
	const existing = await prisma.label.findMany({
		where: { projectId, name: { in: labels.map(l => l.name) } },
		select: { id: true, name: true },
	})
	const byName = new Map(existing.map(l => [l.name, l.id]))
	const ids: string[] = []
	for (const label of labels) {
		const id =
			byName.get(label.name) ??
			(await prisma.label.create({ data: { projectId, name: label.name, color: label.color }, select: { id: true } })).id
		byName.set(label.name, id)
		ids.push(id)
	}
	return [...new Set(ids)]
}

/** Moves a story, its comments and its labels to another project. The caller checks both projects belong to the user. */
export async function moveStory(
	prisma: PrismaClient,
	storyId: string,
	fromProjectId: string,
	toProjectId: string,
	actor: Actor,
): Promise<Story | undefined> {
	const story = await createTrackerDb(prisma, fromProjectId).getStoryById(storyId)
	if (!story) return undefined
	// Re-placing it in the target is part of the move, not a state change of its own
	const target = createTrackerDb(prisma, toProjectId, { actor, record: false })
	const placement = movePlacement(story)
	projectChanged(prisma, toProjectId, [storyId])
	const [labelIds, project, from, presence, waiting] = await Promise.all([
		labelsInTarget(prisma, toProjectId, story.labels),
		prisma.project.findUniqueOrThrow({
			where: { id: toProjectId },
			select: { name: true, ...CALENDAR_SELECT },
		}),
		prisma.project.findUniqueOrThrow({ where: { id: fromProjectId }, select: { name: true } }),
		prisma.story.findUniqueOrThrow({ where: { id: storyId }, select: { startedAt: true, startedByKeyId: true } }),
		storiesWaitingFor(prisma, fromProjectId, [storyId]),
	])
	// Its old board can't find who waited for it once it has left, and velocity counted it there if it was accepted
	projectChanged(prisma, fromProjectId, story.state === 'accepted' ? 'everything' : [storyId, ...waiting])
	const calendar = projectCalendar(project)
	const currentIteration = iterationNumberAt(calendar, new Date())
	await carryPrivateRepo(prisma, fromProjectId, toProjectId, story.proofUrl)

	const fields =
		placement.column === 'icebox' || placement.column === 'closed'
			? {
					state: placement.column === 'closed' ? ('closed' as const) : ('unscheduled' as const),
					iteration: null,
					acceptedAt: null,
				}
			: placement.column === 'current'
				? { state: 'unstarted' as const, iteration: currentIteration, acceptedAt: null }
				: {
						state: 'accepted' as const,
						iteration: iterationNumberAt(calendar, placement.acceptedAt),
						acceptedAt: placement.acceptedAt,
					}

	const moved = await createWithRetry(async () => {
		const [number, position] = await Promise.all([
			reserveStoryNumber(prisma, toProjectId),
			// A closed one keeps a place in the icebox, for when it is reopened
			target.endOfColumn(fields.iteration === null ? 'icebox' : 'current', storyId),
		])
		// Only as it was read: a close or accept saved meanwhile must not be undone here
		const { count } = await prisma.story.updateMany({
			where: { id: storyId, projectId: fromProjectId, state: story.state },
			data: {
				state: fields.state,
				iteration: fields.iteration,
				acceptedAt: fields.acceptedAt,
				projectId: toProjectId,
				number,
				// The target may be past filling these in
				pivotalId: story.pivotalId ?? importedPivotalId(story.description),
				position,
			},
		})
		if (count === 0) return false
		await prisma.story.update({
			where: { id: storyId },
			data: {
				labels: { deleteMany: {}, create: labelIds.map(id => ({ label: { connect: { id } } })) },
				// A story only waits for others in its own project
				blockedBy: { deleteMany: {} },
				blocking: { deleteMany: {} },
			},
		})
		return true
	})
	// Nothing of it has moved yet, so start again from what it is now
	if (!moved) return moveStory(prisma, storyId, fromProjectId, toProjectId, actor)
	// Owners who can't do work in the target project stop owning it there
	const members = await listMembers(prisma, toProjectId)
	const staying = story.owners.flatMap(o =>
		members.filter(m => m.userId === o.userId && canOwnStories(m.role)).map(m => ({ userId: m.userId, email: m.email })),
	)
	const ownersDropped = await replaceOwners(prisma, toProjectId, storyId, staying)
	// To the old project's webhooks the story is gone; they never learn where it went
	queueWebhook(prisma, fromProjectId, actor, {
		kind: 'deleted',
		story: { ...story, labels: story.labels.map(l => l.name), owners: story.owners.flatMap(o => o.email ?? []) },
	})
	// Work in flight ends in the state it had; an unstarted story lands in the icebox
	// The story's history moves with it
	await prisma.storyEvent.updateMany({ where: { storyId }, data: { projectId: toProjectId } })
	await recordRemovals(prisma, actor, fromProjectId, waiting, blockerRemoved(story.number))
	// Before the move itself, as these are numbers in the old project
	const changes: StoryChange[] = (story.blockers ?? []).map(b => blockerRemoved(b.number))
	changes.push({ field: 'project', oldValue: from.name, newValue: project.name })
	const finalState = placement.column === 'current' ? placement.state : fields.state
	if (finalState !== story.state) changes.push({ field: 'state', oldValue: story.state, newValue: finalState })
	changes.push(...ownersDropped)
	await recordStoryEvents(prisma, actor, toProjectId, storyId, changes)

	// Same placement the board gives a story entering that state
	if (placement.column === 'current') {
		await applyStoryState(target, storyId, { state: 'unstarted', iteration: currentIteration }, placement.state)
		// Entering started re-stamps it, but it never stopped: keep who started it and when
		await prisma.story.update({
			where: { id: storyId },
			data: { startedAt: presence.startedAt, startedByKeyId: presence.startedByKeyId },
		})
	}
	// Last, so a failure here leaves the story itself complete
	await leaveNeighboursBehind(prisma, storyId)
	return target.getStoryById(storyId)
}

/** The stories it was moved next to stay in the old project, and their titles with them. */
async function leaveNeighboursBehind(prisma: PrismaClient, storyId: string): Promise<void> {
	for (const move of ['up', 'down'] as const) {
		await prisma.storyEvent.updateMany({
			where: { storyId, field: 'position', newValue: { startsWith: movePrefix(move) } },
			data: { oldValue: null, newValue: storedMove({ move, above: null, below: null }) },
		})
	}
}
