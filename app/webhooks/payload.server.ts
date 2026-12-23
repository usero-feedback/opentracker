import type { Prisma, PrismaClient } from '@prisma/client'
import { githubLoginOf } from '~/github/actor'
import { keyDisplayName } from '~/utils/agent-presence'
import { readChunks } from '~/utils/id-chunks'
import { OWNERS_INCLUDE } from '~/utils/owners.server'
import { emailName } from '~/utils/person-name'
import { splitEvery } from '~/utils/pivotal-import/chunks'
import { countedPoints } from '~/utils/project-settings'
import { IMPORT_ACTOR, type Actor, type StoryChange } from '~/utils/story-events.server'
import { loadTeam } from '~/utils/team-names.server'
import { MAX_BATCH_STORIES, MAX_EVENTS, type QueuedEvent, type StorySnapshot } from './queue.server'

// D1 binds at most about 98 values in a query
const STORIES_PER_QUERY = 90

type Value = string | number | boolean | null

export interface WebhookPayload {
	event:
		| 'story.created'
		| 'story.updated'
		| 'story.state_changed'
		| 'story.deleted'
		| 'comment.added'
		| 'epic.changed'
		| 'import'
		| 'batch'
	at: string
	project: { id: string; name: string }
	/** person is what the board calls whoever did it, or whose agent did; null for an import and GitHub */
	actor: { type: 'person' | 'agent' | 'import' | 'github'; name: string; person: string | null }
	story?: StorySnapshot & { url: string }
	changes?: Array<{ field: string; from: Value; to: Value }>
	comment?: { id: string; content: string }
	epic?: { id: string; name: string; description: string | null; url: string }
	import?: { stories: number }
	/** How many events were left out, and the numbers of up to 50 stories they were about */
	batch?: { events: number; stories: number[] }
}

export interface PayloadProject {
	id: string
	name: string
	estimateBugsAndChores: boolean
}

/** The stories as payloads show them, by id. */
export async function storySnapshots(
	prisma: PrismaClient,
	projectId: string,
	storyIds: string[],
): Promise<Map<string, StorySnapshot>> {
	const read = (where: Prisma.StoryWhereInput) =>
		prisma.story.findMany({
			where: { projectId, ...where },
			select: {
				id: true,
				number: true,
				title: true,
				type: true,
				state: true,
				points: true,
				labels: { select: { label: { select: { name: true } } } },
				owners: OWNERS_INCLUDE,
			},
		})
	const pages = await Promise.all(splitEvery([...new Set(storyIds)], STORIES_PER_QUERY).map(ids => read({ id: { in: ids } })))
	return new Map(
		pages
			.flat()
			.map(story => [
				story.id,
				{ ...story, labels: story.labels.map(l => l.label.name), owners: story.owners.map(o => o.user.email) },
			]),
	)
}

/** What the project's team calls whoever made these changes, by user id. */
export async function actorNames(
	prisma: PrismaClient,
	projectId: string,
	events: readonly QueuedEvent[],
): Promise<Map<string, string>> {
	const ids = [...new Set(events.flatMap(e => e.actor.userId ?? []))]
	const [team, users] = await Promise.all([
		loadTeam(prisma, projectId),
		readChunks(ids, chunk => prisma.user.findMany({ where: { id: { in: chunk } }, select: { id: true, email: true } })),
	])
	return new Map(users.map(user => [user.id, team.call(user).name]))
}

// Story owners are the only people shown by email
function actorPayload(actor: Actor, names: ReadonlyMap<string, string>): WebhookPayload['actor'] {
	const person = names.get(actor.userId ?? '') ?? null
	if (actor.keyId !== null) return { type: 'agent', name: keyDisplayName(actor.label), person }
	if (actor.userId === null && actor.label === IMPORT_ACTOR.label) return { type: 'import', name: 'Pivotal import', person }
	const login = githubLoginOf(actor)
	if (login !== null) return { type: 'github', name: login, person }
	return { type: 'person', name: emailName(actor.label), person }
}

// History keeps every value as text
function typedValue(field: string, value: string | null): Value {
	if (value === null) return null
	if (field === 'points') return Number(value)
	if (field === 'priority') return value === 'true'
	return field === 'requester' ? emailName(value) : value
}

// One entry per label, owner or blocker added or removed
const SET_FIELDS: ReadonlySet<string> = new Set(['label', 'owner', 'blocker'])

/** A field changed twice in one request goes from its first value to its last. */
function mergeChanges(changes: StoryChange[]): StoryChange[] {
	const merged: StoryChange[] = []
	for (const change of changes) {
		const earlier = SET_FIELDS.has(change.field) ? -1 : merged.findIndex(c => c.field === change.field)
		if (earlier === -1) merged.push(change)
		else merged[earlier] = { ...merged[earlier], newValue: change.newValue }
	}
	return merged.filter(c => c.oldValue !== c.newValue)
}

/** One event per story for everything a request changed on it, where the first change was. */
function mergeStoryEvents(events: QueuedEvent[]): QueuedEvent[] {
	const merged: QueuedEvent[] = []
	const indexByStory = new Map<string, number>()
	for (const event of events) {
		if (event.kind !== 'story') {
			merged.push(event)
			continue
		}
		const index = indexByStory.get(event.storyId)
		const earlier = index === undefined ? undefined : merged[index]
		if (index === undefined || earlier?.kind !== 'story') {
			indexByStory.set(event.storyId, merged.length)
			merged.push(event)
		} else {
			merged[index] = { ...earlier, changes: [...earlier.changes, ...event.changes] }
		}
	}
	return merged
}

/** The first 50 payloads, then one that sums up what is left. */
export function capPayloads(payloads: WebhookPayload[]): WebhookPayload[] {
	const rest = payloads.slice(MAX_EVENTS)
	const last = rest.at(-1)
	if (!last) return payloads
	const stories = [...new Set(rest.flatMap(p => p.story?.number ?? []))].slice(0, MAX_BATCH_STORIES)
	const { at, project, actor } = last
	const events = rest.reduce((sum, p) => sum + (p.batch?.events ?? 1), 0)
	return [...payloads.slice(0, MAX_EVENTS), { event: 'batch', at, project, actor, batch: { events, stories } }]
}

/** What to send for one project's changes; a story deleted by a later request is left to that request's event. */
export function buildPayloads(
	events: QueuedEvent[],
	project: PayloadProject,
	stories: ReadonlyMap<string, StorySnapshot>,
	names: ReadonlyMap<string, string>,
	origin: string,
): WebhookPayload[] {
	const board = `${origin}/tracker/${project.id}`
	const storyPayload = (story: StorySnapshot) => ({
		number: story.number,
		id: story.id,
		title: story.title,
		type: story.type,
		state: story.state,
		points: countedPoints(story, project),
		labels: story.labels,
		owners: story.owners,
		url: `${board}?story=${story.number}`,
	})
	return mergeStoryEvents(events).flatMap((event): WebhookPayload[] => {
		const base = {
			at: event.at.toISOString(),
			project: { id: project.id, name: project.name },
			actor: actorPayload(event.actor, names),
		}
		switch (event.kind) {
			case 'story': {
				const story = stories.get(event.storyId)
				if (!story) return []
				// A story moved here is new here; the change itself would name the project it came from
				if (event.changes.some(c => c.field === 'created' || c.field === 'project')) {
					return [{ event: 'story.created', ...base, story: storyPayload(story) }]
				}
				const changes = mergeChanges(event.changes)
				if (changes.length === 0) return []
				return [
					{
						event: changes.some(c => c.field === 'state') ? 'story.state_changed' : 'story.updated',
						...base,
						story: storyPayload(story),
						changes: changes.map(c => ({
							field: c.field,
							from: typedValue(c.field, c.oldValue),
							to: typedValue(c.field, c.newValue),
						})),
					},
				]
			}
			case 'deleted':
				return [{ event: 'story.deleted', ...base, story: storyPayload(event.story) }]
			case 'comment': {
				const story = stories.get(event.storyId)
				return story ? [{ event: 'comment.added', ...base, story: storyPayload(story), comment: event.comment }] : []
			}
			case 'epic':
				return [
					{
						event: 'epic.changed',
						...base,
						epic: { ...event.epic, url: `${board}?epic=${event.epic.id}` },
						changes: event.changes,
					},
				]
			case 'import':
				return [{ event: 'import', ...base, import: { stories: event.stories } }]
			case 'more':
				return [{ event: 'batch', ...base, batch: { events: event.events, stories: [] } }]
		}
	})
}
