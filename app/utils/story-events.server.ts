import type { PrismaClient } from '@prisma/client'
import { githubLoginOf, githubName } from '~/github/actor'
import { queueStoryWebhooks, queueWebhook } from '~/webhooks/queue.server'
import { keyDisplayName } from './agent-presence'
import { seesNames, type BoardAccess, type MemberRole } from './board-access'
import { readChunks } from './id-chunks'
import type { Called } from './owners'
import { EVENT_ROWS_PER_INSERT, REMOVAL_ROWS_PER_INSERT, splitEvery } from './pivotal-import/chunks'
import { isStoryField, type StoryField } from './story-fields'
import { forTeam, forVisitors, moveText } from './story-moves'
import { loadTeam } from './team-names.server'

/** Who is making a change: a person on the board, an API key (MCP or REST), the Pivotal import, or someone on GitHub. */
export interface Actor {
	userId: string | null
	keyId: string | null
	label: string
}

export const IMPORT_ACTOR: Actor = { userId: null, keyId: null, label: 'import' }

export function userActor(user: { id: string; email: string }): Actor {
	return { userId: user.id, keyId: null, label: user.email }
}

export function keyActor(user: { id: string }, key: { id: string; name: string }): Actor {
	return { userId: user.id, keyId: key.id, label: key.name }
}

export { isStoryField, STORY_FIELDS, type StoryField } from './story-fields'

export interface StoryChange {
	field: StoryField
	oldValue: string | null
	newValue: string | null
}

/** The editable fields as history compares them. */
export interface FieldValues {
	title: string
	description: string
	type: string
	points: number | null
	priority: boolean
	deadline: string | null
	blockedReason: string | null
	proofUrl: string | null
}

const VALUE_FIELDS = [
	'title',
	'description',
	'type',
	'points',
	'priority',
	'deadline',
	'blockedReason',
	'proofUrl',
] as const satisfies ReadonlyArray<keyof FieldValues & StoryField>

export function asText(value: string | number | boolean | null): string | null {
	return value === null ? null : String(value)
}

/** One change per field whose value differs; fields left undefined in `after` were not touched. */
export function fieldChanges(before: FieldValues, after: Partial<FieldValues>): StoryChange[] {
	const changes: StoryChange[] = []
	for (const field of VALUE_FIELDS) {
		const next = after[field]
		if (next === undefined) continue
		const oldValue = asText(before[field])
		const newValue = asText(next)
		if (oldValue !== newValue) changes.push({ field, oldValue, newValue })
	}
	return changes
}

/** A label added is (null → name), a label removed is (name → null). */
export function labelChanges(before: string[], after: string[]): StoryChange[] {
	const had = new Set(before)
	const has = new Set(after)
	return [
		...[...has].filter(name => !had.has(name)).map(name => ({ field: 'label' as const, oldValue: null, newValue: name })),
		...[...had].filter(name => !has.has(name)).map(name => ({ field: 'label' as const, oldValue: name, newValue: null })),
	]
}

export interface StoryEventRow {
	id?: string
	storyId: string
	projectId: string
	actorUserId: string | null
	actorKeyId: string | null
	actorLabel: string
	field: StoryField
	oldValue: string | null
	newValue: string | null
	createdAt?: Date
}

export function eventRows(actor: Actor, projectId: string, storyId: string, changes: StoryChange[]): StoryEventRow[] {
	return changes.map(change => ({
		storyId,
		projectId,
		actorUserId: actor.userId,
		actorKeyId: actor.keyId,
		actorLabel: actor.label,
		field: change.field,
		oldValue: change.oldValue,
		newValue: change.newValue,
	}))
}

export async function insertEventRows(prisma: PrismaClient, rows: StoryEventRow[]): Promise<void> {
	for (let i = 0; i < rows.length; i += EVENT_ROWS_PER_INSERT) {
		await prisma.storyEvent.createMany({ data: rows.slice(i, i + EVENT_ROWS_PER_INSERT) })
	}
}

/** Runs after the write lands; a failure is logged, never thrown, so the change itself still succeeds. */
export async function recordStoryEvents(
	prisma: PrismaClient,
	actor: Actor,
	projectId: string,
	storyId: string,
	changes: StoryChange[],
): Promise<void> {
	if (changes.length === 0) return
	queueWebhook(prisma, projectId, actor, { kind: 'story', storyId, changes })
	try {
		await insertEventRows(prisma, eventRows(actor, projectId, storyId, changes))
	} catch (error) {
		console.error(`recordStoryEvents failed (storyId=${storyId}):`, error)
	}
}

// A Worker holds six connections open at once
const INSERTS_AT_ONCE = 6

/** The same value taken off many stories, in as few inserts as D1 allows; a failure is logged, never thrown. */
export async function recordRemovals(
	prisma: PrismaClient,
	actor: Actor,
	projectId: string,
	storyIds: string[],
	{ field, oldValue }: { field: StoryField; oldValue: string },
): Promise<void> {
	queueStoryWebhooks(prisma, projectId, actor, storyIds, [{ field, oldValue, newValue: null }])
	const row = { projectId, actorUserId: actor.userId, actorKeyId: actor.keyId, actorLabel: actor.label, field, oldValue }
	const insert = (ids: string[]) => prisma.storyEvent.createMany({ data: ids.map(storyId => ({ ...row, storyId })) })
	const record = async (ids: string[]) => {
		try {
			await insert(ids)
		} catch {
			// One story deleted meanwhile refuses the whole insert; the rest still get theirs
			const left = await prisma.story.findMany({ where: { id: { in: ids } }, select: { id: true } })
			await insert(left.map(s => s.id))
		}
	}
	for (const group of splitEvery(splitEvery(storyIds, REMOVAL_ROWS_PER_INSERT), INSERTS_AT_ONCE)) {
		const results = await Promise.allSettled(group.map(record))
		for (const r of results) {
			if (r.status === 'rejected') console.error(`recordRemovals failed (projectId=${projectId}):`, r.reason)
		}
	}
}

export interface StoredEvent {
	id: string
	field: string
	oldValue: string | null
	newValue: string | null
	actorUserId: string | null
	actorKeyId: string | null
	actorLabel: string
	createdAt: Date
}

export interface NamedEvent extends StoredEvent {
	/** Who is behind it, as the project's team sees them now; for an agent, its key's owner. Null when there is none or we can't be sure */
	person: Called | null
	/** The name chosen by the owner or requester in the value */
	valueName: string | null
}

/** When each of these stories last came from a JSON import. It matches keys by name alone, so an agent from before proves nobody. */
export async function importTimes(prisma: PrismaClient, storyIds: readonly string[]): Promise<Map<string, Date>> {
	const imports = await readChunks([...new Set(storyIds)], chunk =>
		prisma.storyEvent.groupBy({
			by: ['storyId'],
			where: { storyId: { in: chunk }, field: 'imported' },
			_max: { createdAt: true },
		}),
	)
	return new Map(imports.flatMap(i => (i._max.createdAt ? [[i.storyId, i._max.createdAt]] : [])))
}

/** A renamed key shows its name now on every change it made; a revoked one keeps the name recorded at the time, and names nobody. */
export async function withActors<T extends StoredEvent & { storyId: string }>(
	prisma: PrismaClient,
	projectId: string,
	events: T[],
): Promise<Array<T & NamedEvent>> {
	const byAgents = events.filter(e => e.actorKeyId !== null)
	const keyIds = [...new Set(byAgents.flatMap(e => e.actorKeyId ?? []))]
	const userIds = [...new Set(events.flatMap(e => (e.actorKeyId === null ? (e.actorUserId ?? []) : [])))]
	const account = { id: true, email: true } as const
	const [team, keyRows, userRows, importedAt] = await Promise.all([
		loadTeam(prisma, projectId),
		readChunks(keyIds, chunk =>
			prisma.apiKey.findMany({ where: { id: { in: chunk } }, select: { id: true, name: true, user: { select: account } } }),
		),
		readChunks(userIds, chunk => prisma.user.findMany({ where: { id: { in: chunk } }, select: account })),
		importTimes(
			prisma,
			byAgents.map(e => e.storyId),
		),
	])
	const keys = new Map(keyRows.map(k => [k.id, k]))
	const users = new Map(userRows.map(user => [user.id, team.call(user)]))
	return events.map(e => {
		const about = e.field === 'owner' || e.field === 'requester' ? (e.newValue ?? e.oldValue) : null
		const valueName = about === null ? null : team.chosenBy(about)
		if (e.actorKeyId === null) return { ...e, person: users.get(e.actorUserId ?? '') ?? null, valueName }
		const key = keys.get(e.actorKeyId)
		const imported = importedAt.get(e.storyId)
		const isSure = imported === undefined || imported < e.createdAt
		return { ...e, actorLabel: key?.name ?? e.actorLabel, person: isSure && key ? team.call(key.user) : null, valueName }
	})
}

/** The GitHub login behind a recorded change, or null when something else made it. */
export function eventGitHubLogin(event: Pick<StoredEvent, 'actorUserId' | 'actorKeyId' | 'actorLabel'>): string | null {
	return githubLoginOf({ userId: event.actorUserId, keyId: event.actorKeyId, label: event.actorLabel })
}

export type ActorKind = 'you' | 'person' | 'agent' | 'import' | 'github'

export interface HistoryEntry {
	id: string
	field: StoryField
	oldValue: string | null
	newValue: string | null
	/** True for a public viewer, who sees that the text changed but not what it said */
	valuesHidden: boolean
	actor: string
	actorKind: ActorKind
	// The three below are null for the public, and missing from a server older than this tab
	/** Whose agent the actor is; null for anyone else and when we can't be sure */
	person?: string | null
	/** The email behind a name someone chose */
	email?: string | null
	/** The name the owner or requester in the value chose; its email is the value itself */
	valueName?: string | null
	at: string
	revertible: boolean
}

export const HISTORY_PAGE = 50

/** One page of a story's history for its open card. */
export interface HistoryData {
	entries: HistoryEntry[]
	hasMore: boolean
}

/** The story as it is now, to tell which changes a revert would still undo. */
export interface CurrentValues extends FieldValues {
	state: string
	labels: string[]
}

const REVERTIBLE: ReadonlySet<StoryField> = new Set([
	'title',
	'description',
	'type',
	'points',
	'priority',
	'deadline',
	'blockedReason',
	'proofUrl',
	'state',
	'label',
])

/** False when reverting would change nothing, or cannot apply (points on a release, an empty title). */
export function canRevert(event: { field: StoryField; oldValue: string | null; newValue: string | null }, now: CurrentValues) {
	if (!REVERTIBLE.has(event.field)) return false
	switch (event.field) {
		case 'label':
			return event.oldValue === null
				? event.newValue !== null && now.labels.includes(event.newValue)
				: !now.labels.includes(event.oldValue)
		case 'state':
			// Only undoing the close itself takes a story out of closed, and an accepted one can't be closed
			if (now.state === 'closed' && event.newValue !== 'closed') return false
			if (now.state === 'accepted' && event.oldValue === 'closed') return false
			return event.oldValue !== null && event.oldValue !== now.state
		case 'title':
		case 'type':
			return event.oldValue !== null && event.oldValue !== now[event.field]
		case 'points':
			if (now.type === 'release' && event.oldValue !== null) return false
			return event.oldValue !== asText(now.points)
		case 'description':
			return (event.oldValue ?? '') !== now.description
		case 'priority':
		case 'deadline':
		case 'blockedReason':
		case 'proofUrl':
			return event.oldValue !== asText(now[event.field])
		default:
			return false
	}
}

export interface HistoryReader {
	access: BoardAccess
	userId: string | null
	/** Each member's role now, for the labels the public sees instead of names */
	roles: ReadonlyMap<string, MemberRole>
	canEdit: boolean
}

const ROLE_LABEL: Record<MemberRole, string> = { owner: 'Owner', member: 'Member', viewer: 'Viewer' }

function actorKindOf(event: StoredEvent, reader: HistoryReader): ActorKind {
	if (event.actorKeyId !== null) return 'agent'
	if (event.actorUserId === null) return eventGitHubLogin(event) === null ? 'import' : 'github'
	return event.actorUserId === reader.userId ? 'you' : 'person'
}

// Starts the line as written; key and people names keep their own case
function actorNameOf(event: NamedEvent, kind: ActorKind, reader: HistoryReader): string {
	const named = seesNames(reader.access)
	switch (kind) {
		case 'agent':
			return named ? keyDisplayName(event.actorLabel) : 'Agent'
		case 'import':
			return event.actorLabel === IMPORT_ACTOR.label ? 'Pivotal import' : 'Someone'
		case 'github':
			return named ? githubName(eventGitHubLogin(event) ?? '') : 'GitHub'
		case 'you':
			return 'You'
		case 'person': {
			// Without a chosen name, the email they had at the time
			if (named) return event.person?.email ? event.person.name : keyDisplayName(event.actorLabel)
			const role = event.actorUserId === null ? undefined : reader.roles.get(event.actorUserId)
			return role ? ROLE_LABEL[role] : 'Someone'
		}
	}
}

// Text written before a board went public, other projects' names, people's emails and private repositories stay with the team
const HIDDEN_FROM_VIEWERS: ReadonlySet<StoryField> = new Set([
	'title',
	'description',
	'proofUrl',
	'project',
	'owner',
	'requester',
	'imported',
])

/** What only the team is told about who made a change. */
function peopleIn(
	event: NamedEvent,
	kind: ActorKind,
	reader: HistoryReader,
): Pick<HistoryEntry, 'person' | 'email' | 'valueName'> {
	if (!seesNames(reader.access)) return { person: null, email: null, valueName: null }
	const { person, valueName } = event
	return {
		person: kind === 'agent' ? (person?.name ?? null) : null,
		email: kind === 'you' ? null : (person?.email ?? null),
		valueName,
	}
}

/** Display names for the reader: the team sees key names, people and every value; the public sees roles, never an email or old text. */
export function historyEntries(events: NamedEvent[], reader: HistoryReader, current: CurrentValues): HistoryEntry[] {
	return events.flatMap((event, i) => {
		if (!isStoryField(event.field)) return []
		const kind = actorKindOf(event, reader)
		// A blocker from before a move between projects is a number in the other one
		const isElsewhere = event.field === 'blocker' && events.slice(0, i).some(newer => newer.field === 'project')
		const valuesHidden = !seesNames(reader.access) && (HIDDEN_FROM_VIEWERS.has(event.field) || isElsewhere)
		const entry = { field: event.field, oldValue: event.oldValue, newValue: event.newValue }
		// Visitors get the number of the story it went next to, not the title it had then
		const shown = event.field === 'position' ? moveText(event, seesNames(reader.access) ? forTeam : forVisitors) : event
		return [
			{
				id: event.id,
				field: event.field,
				oldValue: valuesHidden ? null : shown.oldValue,
				newValue: valuesHidden ? null : shown.newValue,
				valuesHidden,
				actor: actorNameOf(event, kind, reader),
				actorKind: kind,
				...peopleIn(event, kind, reader),
				at: event.createdAt.toISOString(),
				revertible: reader.canEdit && canRevert(entry, current),
			},
		]
	})
}
