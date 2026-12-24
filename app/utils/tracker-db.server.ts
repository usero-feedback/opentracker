// Tracker database client with Prisma data access layer
// Multi-tenant aware - all operations scoped by projectId

import { Prisma, type PrismaClient } from '@prisma/client'
import { keyDisplayName } from './agent-presence'
import { loadTeam, loadTeams, type Team } from './team-names.server'
import { githubLoginOf, githubName } from '~/github/actor'
import { visitorComments } from '~/github/visitors.server'
import type { StoryDescription } from '~/live/descriptions'
import type { StoryBlocker } from './blockers'
import { descriptionOf } from './board-story'
import {
	applyBlockers,
	blockerRemoved,
	planBlockers,
	storiesWaitingFor,
	storyBlockers,
	withBlockers,
	type BlockerPlan,
	type BlockerRefusal,
} from './blockers.server'
import { commentCounts } from './comment-counts.server'
import { groupBy } from './group-by'
import { readChunks } from './id-chunks'
import { iterationNumberAt } from './iterations'
import { CALENDAR_SELECT, projectCalendar } from './project-settings'
import { loadEstimateRules } from './project-settings.server'
import { defaultLabelColor, findLabelByName, normaliseLabelName } from './label-colors'
import {
	appendPosition,
	CURRENT_COLUMN_STATES,
	isCurrentColumnState,
	isWorkInProgress,
	isSettled,
	spreadBelow,
	transitionPosition,
	WORK_IN_PROGRESS_STATES,
} from './story-position'
import { createWithRetry, reserveStoryNumber } from './story-number'
import {
	asText,
	fieldChanges,
	importTimes,
	labelChanges,
	recordRemovals,
	recordStoryEvents,
	withActors,
	type Actor,
	type NamedEvent,
	type StoredEvent,
	type StoryChange,
} from './story-events.server'
import { recordMove, type StoryMove } from './record-move.server'
import { savedVersion } from './story-drafts'
import type { StoryParam } from './story-link'
import { keepTheirTicks, parseTasks, setTaskDone } from './tasks'
import { storyOwner, type StoryOwner } from './owners'
import { addOwner, OWNERS_INCLUDE, ownIfUnowned, removeOwner, replaceOwners, type OwnerAdd } from './owners.server'
import {
	readMoves,
	sealedMoves,
	storeMoves,
	withMove,
	type StoryMoveRecord,
	type StoryNear,
	type StoryPlaceValues,
	type UndoRefusal,
	type UndoStep,
} from './undo'
import { isWaiting } from './waiting'
import { projectChanged } from '~/live/notify.server'
import { storySnapshots } from '~/webhooks/payload.server'
import { queueWebhook } from '~/webhooks/queue.server'

// Writes from a caller that named nobody still show in history
const UNKNOWN_ACTOR: Actor = { userId: null, keyId: null, label: 'someone' }

const FIELD_VALUES_SELECT = {
	title: true,
	description: true,
	type: true,
	points: true,
	priority: true,
	deadline: true,
	blockedReason: true,
	proofUrl: true,
} as const

const STATE_SELECT = {
	number: true,
	title: true,
	state: true,
	priority: true,
	position: true,
	iteration: true,
	acceptedAt: true,
	startedAt: true,
	startedByKeyId: true,
	finishedAt: true,
	rejectedAt: true,
	recentMoves: true,
	updatedAt: true,
} as const

/** Where a story stands, and all that a change of state or place replaces. */
export interface StoredState extends StoryPlaceValues {
	number: number
	title: string
	priority: boolean
	recentMoves: string | null
	updatedAt: Date
}

const placeValues = (story: StoredState): StoryPlaceValues => ({
	state: story.state,
	position: story.position,
	iteration: story.iteration,
	// Without a date it counts from its last change, which an undo moves
	acceptedAt: story.state === 'accepted' ? (story.acceptedAt ?? story.updatedAt) : story.acceptedAt,
	startedAt: story.startedAt,
	startedByKeyId: story.startedByKeyId,
	finishedAt: story.finishedAt,
	rejectedAt: story.rejectedAt,
})

/** The story after a write, where undefined left a field alone. */
function overwrite(story: StoredState, written: { [K in keyof StoredState]?: StoredState[K] | undefined }): StoredState {
	const keep = <T>(next: T | undefined, now: T): T => (next === undefined ? now : next)
	return {
		...story,
		state: keep(written.state, story.state),
		priority: keep(written.priority, story.priority),
		position: keep(written.position, story.position),
		iteration: keep(written.iteration, story.iteration),
		acceptedAt: keep(written.acceptedAt, story.acceptedAt),
		startedAt: keep(written.startedAt, story.startedAt),
		startedByKeyId: keep(written.startedByKeyId, story.startedByKeyId),
		finishedAt: keep(written.finishedAt, story.finishedAt),
		rejectedAt: keep(written.rejectedAt, story.rejectedAt),
		recentMoves: keep(written.recentMoves, story.recentMoves),
		updatedAt: keep(written.updatedAt, story.updatedAt),
	}
}

// Each try reads the story again after someone else changed its state or place
const STATE_ATTEMPTS = 5
/** Others kept changing the story, so its state and place stay theirs. The message is for whoever asked. */
export class StoryBusyError extends Error {
	constructor() {
		super('Someone else is changing this story. Try again.')
	}
}

const EVENT_SELECT = {
	id: true,
	storyId: true,
	field: true,
	oldValue: true,
	newValue: true,
	actorUserId: true,
	actorKeyId: true,
	actorLabel: true,
	createdAt: true,
} as const

export type TaskToggleResult = { status: 'ok'; description: string } | { status: 'conflict' } | { status: 'notFound' }

export type StoryType = 'feature' | 'bug' | 'chore' | 'release'
export type StoryState = 'unscheduled' | 'unstarted' | 'started' | 'finished' | 'delivered' | 'accepted' | 'rejected' | 'closed'

/** Why a story wasn't closed; nothing was saved. */
export type CloseRefusal = 'notFound' | 'accepted' | 'closed' | 'busy'

export interface Label {
	id: string
	name: string
	color: string
}

export interface Comment {
	id: string
	content: string
	/** Display name of whoever wrote it; null when the account is gone or the viewer is the public */
	author: string | null
	/** Their email, only beside a name they chose; null, like the agent, for the public */
	authorEmail: string | null
	/** Display name of the author's API key that wrote it; null for a person */
	agent: string | null
	createdAt: Date
}

// No chosen name: loadTeam knows who is told it
const ACCOUNT_SELECT = { id: true, email: true } as const
type Account = { id: string; email: string }

const COMMENTS_INCLUDE = {
	orderBy: { createdAt: 'asc' },
	include: { author: { select: ACCOUNT_SELECT }, apiKey: { select: { name: true } } },
} as const

interface CommentRecord {
	id: string
	content: string
	createdAt: Date
	author: Account | null
	apiKey: { name: string } | null
	githubLogin: string | null
}

function mapComment({ id, content, createdAt, author, apiKey, githubLogin }: CommentRecord, team: Team): Comment {
	const name = githubLogin === null ? null : githubName(githubLogin)
	const writer = author && team.call(author)
	return {
		id,
		content,
		author: writer?.name ?? name,
		authorEmail: writer?.email ?? null,
		agent: apiKey ? keyDisplayName(apiKey.name) : null,
		createdAt,
	}
}

/** For the public: no names, and nothing a commit or pull request said, since its repository may be private. */
function mapPublicComment(c: CommentRecord): Comment {
	const content = c.githubLogin === null ? c.content : 'Mentioned on GitHub.'
	return { id: c.id, content, author: null, authorEmail: null, agent: null, createdAt: c.createdAt }
}

export interface Story {
	id: string
	number: number
	/** Its id in Pivotal Tracker; null when it didn't come from there */
	pivotalId: string | null
	title: string
	description: string
	type: StoryType
	state: StoryState
	points: number | null
	labels: Label[]
	comments?: Comment[] // Optional - only loaded when story is expanded (lazy-loaded)
	commentCount: number
	priority: boolean
	iteration: number | null
	position: number
	deadline: string | null // ISO date string, only for release type
	acceptedAt: Date | null
	/** Since when it waits for review; null unless finished or delivered, and when nobody knows */
	finishedAt: Date | null
	/** When its last review ended in a reject, if that is known; pages aren't sent it */
	rejectedAt?: Date | null
	/** The typed note on why it is blocked; null when there is none. isBlocked says whether anything blocks it */
	blockedReason: string | null
	/** The stories it waits for, accepted ones too, by number; left out when there are none */
	blockers?: StoryBlocker[]
	/** The closed ones, which a page gets apart: see sendClosedApart */
	closedBlockers?: StoryBlocker[]
	startedAt: Date | null
	/** Display name of the API key that started it; null for a person on the board */
	startedBy: string | null
	/** Display name of that key's owner, in lists only; null for a person's start, for the public and when an import can't tell */
	startedByPerson: string | null
	/** That owner's email, only beside a name they chose */
	startedByEmail: string | null
	proofUrl: string | null
	/** Display name of whoever filed it; null for the public or a deleted account */
	requestedBy: string | null
	/** Their email, only beside a name they chose */
	requestedByEmail: string | null
	/** null for the public or a deleted account */
	requestedById: string | null
	/** Who is doing it, in the order they were added */
	owners: StoryOwner[]
	createdAt: Date
	updatedAt: Date
}

// Who started a story and when: stamped on entering started, cleared back in the backlog or icebox
export function startStamp(
	state: StoryState | undefined,
	actorKeyId: string | null,
	now: Date,
): { startedAt: Date | null | undefined; startedByKeyId: string | null | undefined } {
	if (state === 'started') return { startedAt: now, startedByKeyId: actorKeyId }
	if (state === 'unstarted' || state === 'unscheduled') return { startedAt: null, startedByKeyId: null }
	return { startedAt: undefined, startedByKeyId: undefined }
}

/** When it was finished: kept on to delivered and back out of accepted or closed, cleared once it is sent back. */
export function finishStamp(
	before: { state: string; finishedAt: Date | null },
	to: StoryState | undefined,
	now: Date,
): Date | null | undefined {
	if (to === undefined || isSettled(to)) return undefined
	if (!isWaiting(to)) return null
	if (isWaiting(before.state)) return undefined
	return (isSettled(before.state) ? before.finishedAt : null) ?? now
}

/** When a review ended in a reject. Back to rejected from anywhere else, as by a revert, it is still the same reject. */
const rejectStamp = (from: StoryState, to: StoryState | undefined, now: Date): Date | undefined =>
	to === 'rejected' && (isWaiting(from) || from === 'accepted') ? now : undefined

const waitingSince = ({ state, finishedAt }: Pick<StoryRow, 'state' | 'finishedAt'>) => (isWaiting(state) ? finishedAt : null)

/** History rows for a state or priority write; the same value again is no change. */
export function stateChanges(
	before: { state: string; priority: boolean },
	fields: { state?: StoryState; priority?: boolean },
): StoryChange[] {
	const changes: StoryChange[] = []
	if (fields.state !== undefined && fields.state !== before.state)
		changes.push({ field: 'state', oldValue: before.state, newValue: fields.state })
	if (fields.priority !== undefined && fields.priority !== before.priority)
		changes.push({ field: 'priority', oldValue: asText(before.priority), newValue: asText(fields.priority) })
	return changes
}

// Relations and columns every story read needs for presence, proof and people
const PRESENCE_INCLUDE = {
	startedByKey: { select: { name: true, user: { select: ACCOUNT_SELECT } } },
	requestedBy: { select: ACCOUNT_SELECT },
	owners: OWNERS_INCLUDE,
} as const

interface PresenceRecord {
	startedAt: Date | null
	proofUrl: string | null
	startedByKey: { name: string; user: Account } | null
	requestedById: string | null
	requestedBy: Account | null
	owners: Array<{ user: Account }>
}

type PresenceField =
	| 'startedAt'
	| 'startedBy'
	| 'startedByPerson'
	| 'startedByEmail'
	| 'proofUrl'
	| 'requestedBy'
	| 'requestedByEmail'
	| 'requestedById'
	| 'owners'

function presenceFields(record: PresenceRecord, team: Team): Pick<Story, PresenceField> {
	const requester = record.requestedBy && team.call(record.requestedBy)
	return {
		startedAt: record.startedAt,
		startedBy: record.startedByKey ? keyDisplayName(record.startedByKey.name) : null,
		startedByPerson: null,
		startedByEmail: null,
		proofUrl: record.proofUrl,
		requestedBy: requester?.name ?? null,
		requestedByEmail: requester?.email ?? null,
		requestedById: record.requestedBy ? record.requestedById : null,
		owners: record.owners.map(o => storyOwner(o.user, team.call(o.user))),
	}
}

export type NewStory = Pick<
	Story,
	'title' | 'description' | 'type' | 'state' | 'points' | 'priority' | 'iteration' | 'deadline' | 'labels'
> & { id?: string }

export type StoryEdits = Partial<
	Pick<Story, 'title' | 'description' | 'type' | 'points' | 'priority' | 'deadline' | 'labels' | 'blockedReason' | 'proofUrl'>
>

/** New text per field, with the versions it may replace. */
export type TextEdits = Partial<Record<'title' | 'description', { text: string; versions: readonly string[] }>>

// Convert Prisma story record to Story interface
function mapStory(record: Omit<ListRecord, 'projectId' | 'startedByKeyId'> & { comments: CommentRecord[] }, team: Team): Story {
	return {
		id: record.id,
		number: record.number,
		pivotalId: record.pivotalId,
		title: record.title,
		description: record.description,
		type: record.type as StoryType,
		state: record.state as StoryState,
		points: record.points,
		priority: record.priority,
		iteration: record.iteration,
		position: record.position,
		deadline: record.deadline,
		acceptedAt: record.acceptedAt,
		finishedAt: waitingSince(record),
		rejectedAt: record.rejectedAt,
		blockedReason: record.blockedReason,
		labels: record.labels.map(sl => sl.label),
		comments: record.comments.map(c => mapComment(c, team)),
		commentCount: record.comments.length,
		...presenceFields(record, team),
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
	}
}

// Convert Prisma story record to Story interface WITHOUT loading comments (for list views)
// This is used for lazy-loading optimization - comments are fetched separately when a story is expanded
export interface StoryRow {
	id: string
	projectId: string
	number: number
	pivotalId: string | null
	title: string
	description: string
	type: string
	state: string
	points: number | null
	priority: boolean
	iteration: number | null
	position: number
	deadline: string | null
	acceptedAt: Date | null
	finishedAt: Date | null
	rejectedAt: Date | null
	blockedReason: string | null
	startedAt: Date | null
	proofUrl: string | null
	startedByKeyId: string | null
	requestedById: string | null
	createdAt: Date
	updatedAt: Date
}

type ListRecord = StoryRow & {
	startedByKey: PresenceRecord['startedByKey']
	requestedBy: Account | null
	owners: PresenceRecord['owners']
	labels: Array<{
		label: {
			id: string
			name: string
			color: string
		}
	}>
}

function mapStoryWithoutComments(record: ListRecord, commentCount: number, team: Team): Story {
	return {
		id: record.id,
		number: record.number,
		pivotalId: record.pivotalId,
		title: record.title,
		description: record.description,
		type: record.type as StoryType,
		state: record.state as StoryState,
		points: record.points,
		priority: record.priority,
		iteration: record.iteration,
		position: record.position,
		deadline: record.deadline,
		acceptedAt: record.acceptedAt,
		finishedAt: waitingSince(record),
		rejectedAt: record.rejectedAt,
		blockedReason: record.blockedReason,
		labels: record.labels.map(sl => sl.label),
		// comments is intentionally omitted - will be lazy-loaded when story is expanded
		commentCount,
		...presenceFields(record, team),
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
	}
}

/** A story's comments, oldest first, with who wrote them, in two waits. */
async function commentRecords(prisma: PrismaClient, storyId: string): Promise<CommentRecord[]> {
	const comments = await prisma.comment.findMany({ where: { storyId }, orderBy: { createdAt: 'asc' } })
	const [users, keys] = await Promise.all([
		readChunks(distinct(comments.map(c => c.authorId)), chunk =>
			prisma.user.findMany({ where: { id: { in: chunk } }, select: ACCOUNT_SELECT }),
		),
		readChunks(distinct(comments.map(c => c.apiKeyId)), chunk =>
			prisma.apiKey.findMany({ where: { id: { in: chunk } }, select: { id: true, name: true } }),
		),
	])
	return comments.map(comment => ({
		...comment,
		author: users.find(u => u.id === comment.authorId) ?? null,
		apiKey: keys.find(k => k.id === comment.apiKeyId) ?? null,
	}))
}

const distinct = <T>(values: ReadonlyArray<T | null>) => [...new Set(values)].filter(value => value !== null)

/** Labels, owners and people for these stories in two waits; an `include` reads each relation in turn, eight waits. */
async function withRelations(
	prisma: PrismaClient,
	rows: readonly StoryRow[],
	labelsRead?: Promise<Label[]>,
): Promise<ListRecord[]> {
	const ids = rows.map(r => r.id)
	const label = { id: true, name: true, color: true } as const
	const [links, projectLabels, owners, keys] = await Promise.all([
		readChunks(ids, chunk =>
			prisma.storyLabel.findMany({ where: { storyId: { in: chunk } }, select: { storyId: true, labelId: true } }),
		),
		labelsRead ??
			readChunks(distinct(rows.map(r => r.projectId)), chunk =>
				prisma.label.findMany({ where: { projectId: { in: chunk } }, select: label }),
			),
		readChunks(ids, chunk =>
			prisma.storyOwner.findMany({
				where: { storyId: { in: chunk } },
				orderBy: { createdAt: 'asc' },
				select: { storyId: true, userId: true },
			}),
		),
		readChunks(distinct(rows.map(r => r.startedByKeyId)), chunk =>
			prisma.apiKey.findMany({ where: { id: { in: chunk } }, select: { id: true, name: true, userId: true } }),
		),
	])
	const labelById = new Map(projectLabels.map(l => [l.id, l]))
	const userIds = distinct([...rows.map(r => r.requestedById), ...owners.map(o => o.userId), ...keys.map(k => k.userId)])
	const [strays, users] = await Promise.all([
		// Another project's label, should a story ever carry one
		readChunks(
			distinct(links.map(l => l.labelId)).filter(id => !labelById.has(id)),
			chunk => prisma.label.findMany({ where: { id: { in: chunk } }, select: label }),
		),
		readChunks(userIds, chunk => prisma.user.findMany({ where: { id: { in: chunk } }, select: ACCOUNT_SELECT })),
	])
	for (const stray of strays) labelById.set(stray.id, stray)
	const userById = new Map(users.map(u => [u.id, u]))
	const keyById = new Map(
		keys.flatMap(({ id, name, userId }) => {
			const user = userById.get(userId)
			return user ? [[id, { name, user }] as const] : []
		}),
	)
	const linksOf = groupBy(links, l => l.storyId)
	const ownersOf = groupBy(owners, o => o.storyId)
	return rows.map(row => ({
		...row,
		startedByKey: keyById.get(row.startedByKeyId ?? '') ?? null,
		requestedBy: userById.get(row.requestedById ?? '') ?? null,
		owners: (ownersOf.get(row.id) ?? []).flatMap(o => {
			const user = userById.get(o.userId)
			return user ? [{ user }] : []
		}),
		labels: (linksOf.get(row.id) ?? []).flatMap(l => {
			const found = labelById.get(l.labelId)
			return found ? [{ label: found }] : []
		}),
	}))
}

/** Stories for a list, in the order given, each with how many comments it has but not the comments. */
export async function toListStories(
	prisma: PrismaClient,
	rows: readonly StoryRow[],
	/** The project's labels, for a caller that reads them anyway */
	labelsRead?: Promise<Label[]>,
): Promise<Story[]> {
	if (rows.length === 0) return []
	const projectIds = distinct(rows.map(r => r.projectId))
	const started = rows.filter(r => r.state === 'started' && r.startedAt && r.startedByKeyId)
	const [records, counts, importedAt, teamOf] = await Promise.all([
		withRelations(prisma, rows, labelsRead),
		commentCounts(
			prisma,
			rows.map(r => r.id),
		),
		importTimes(
			prisma,
			started.map(r => r.id),
		),
		loadTeams(prisma, projectIds),
	])
	const teams = new Map(projectIds.map(id => [id, teamOf(id)]))
	// Whose agent is on it. A JSON import matches keys by name alone, so a start from before one names nobody
	const starterOf = ({ id, state, startedAt, startedByKey }: ListRecord) => {
		const imported = importedAt.get(id)
		return state === 'started' && startedAt && !(imported && imported >= startedAt) ? startedByKey?.user : undefined
	}
	return records.map(record => {
		const team = teams.get(record.projectId) ?? teamOf(record.projectId)
		const account = starterOf(record)
		const starter = account && team.call(account)
		return {
			...mapStoryWithoutComments(record, counts.get(record.id) ?? 0, team),
			startedByPerson: starter?.name ?? null,
			startedByEmail: starter?.email ?? null,
		}
	})
}

/** toListStories, with what each waits for. A whole board reads its project's blockers once instead. */
export async function listStoriesWithBlockers(prisma: PrismaClient, records: readonly StoryRow[]): Promise<Story[]> {
	const [stories, blockers] = await Promise.all([
		toListStories(prisma, records),
		storyBlockers(
			prisma,
			records.map(r => r.id),
		),
	])
	return withBlockers(stories, blockers)
}

/** These stories by id, for a list; the caller has checked access to each. */
export async function getListStories(prisma: PrismaClient, ids: readonly string[]): Promise<Map<string, Story>> {
	const records = await readChunks(ids, chunk =>
		prisma.story.findMany({ where: { id: { in: chunk } }, omit: { recentMoves: true } }),
	)
	const stories = await listStoriesWithBlockers(prisma, records)
	return new Map(stories.map(story => [story.id, story]))
}

// ============================================================================
// Public API - Multi-tenant tracker database
// ============================================================================

// actor: who is making the changes, for story history and as the author of stories and comments; its key, if any, is recorded on any story it starts.
// record false: internal re-placement (a move between projects) that is not a change of its own
// movesFrom: states a story may be in for its state, place or priority to be written, checked by every such write itself
export function createTrackerDb(
	prisma: PrismaClient,
	projectId: string,
	{
		actor = UNKNOWN_ACTOR,
		record = true,
		movesFrom,
	}: { actor?: Actor; record?: boolean; movesFrom?: readonly StoryState[] } = {},
) {
	const actorKeyId = actor.keyId
	const actorUserId = actor.userId
	// Only a person can undo, and only on the board
	const personId = record && actorKeyId === null ? actorUserId : null
	// One request, one change to undo, however many writes it takes
	const changeId = crypto.randomUUID()
	let undoStep: UndoStep | null = null
	// As last read or written here; a write over an outdated one doesn't land, and reads it again
	const known = new Map<string, StoredState>()
	const readState = async (id: string): Promise<StoredState | undefined> => {
		const row = await prisma.story.findFirst({ where: { id, projectId }, select: STATE_SELECT })
		if (!row) return undefined
		const story = { ...row, state: row.state as StoryState }
		known.set(id, story)
		return story
	}
	// Every write below calls this once it lands, so open boards reload
	const changed = () => projectChanged(prisma, projectId)
	const recordChanges = (storyId: string, changes: StoryChange[]) =>
		record ? recordStoryEvents(prisma, actor, projectId, storyId, changes) : Promise.resolve()
	const saveComment = (storyId: string, content: string) =>
		prisma.comment.create({
			data: { storyId, content, authorId: actorUserId, apiKeyId: actorKeyId, githubLogin: githubLoginOf(actor) },
			include: COMMENTS_INCLUDE.include,
		})
	const commentAdded = (storyId: string, { id, content }: { id: string; content: string }) => {
		changed()
		queueWebhook(prisma, projectId, actor, { kind: 'comment', storyId, comment: { id, content } })
	}
	return {
		actor,

		// Stories - query methods
		/**
		 * The board's columns: every open story, and those accepted since a date or, without one, ever. Read together, so what they
		 * share is read once. `newest` keeps only that many of the accepted ones.
		 */
		async getBoardStories(
			since?: Date,
			labelsRead?: Promise<Label[]>,
			newest?: number,
		): Promise<{ current: Story[]; icebox: Story[]; accepted: Story[] }> {
			const readAccepted = (where: Prisma.StoryWhereInput) =>
				prisma.story.findMany({
					where: { projectId, state: 'accepted', ...where },
					orderBy: [{ acceptedAt: 'desc' }, { updatedAt: 'desc' }],
					take: newest,
					omit: { recentMoves: true },
				})
			const [open, ...accepted] = await Promise.all([
				prisma.story.findMany({
					where: { projectId, state: { in: [...CURRENT_COLUMN_STATES, 'unscheduled'] } },
					orderBy: [{ position: 'asc' }, { number: 'asc' }],
					omit: { recentMoves: true },
				}),
				// Two queries, not an OR, so each is an index range instead of a scan of every accepted story.
				// A null acceptedAt falls back to updatedAt
				...(since
					? [readAccepted({ acceptedAt: { gte: since } }), readAccepted({ acceptedAt: null, updatedAt: { gte: since } })]
					: [readAccepted({})]),
			])
			const acceptTime = (row: (typeof open)[number]) => (row.acceptedAt ?? row.updatedAt).getTime()
			const acceptedRows =
				newest === undefined
					? accepted.flat()
					: accepted
							.flat()
							.sort((a, b) => acceptTime(b) - acceptTime(a))
							.slice(0, newest)
			const stories = await toListStories(prisma, [...open, ...acceptedRows], labelsRead)
			return {
				current: stories.filter(s => isCurrentColumnState(s.state)),
				icebox: stories.filter(s => s.state === 'unscheduled'),
				accepted: stories.filter(s => s.state === 'accepted'),
			}
		},

		/** An epic's accepted stories, newest first. */
		async getAcceptedInEpic(epicId: string): Promise<Story[]> {
			// Its label first: matched through the epic, D1 looks the epic up again for every accepted story
			const epic = await prisma.epic.findFirst({ where: { id: epicId, projectId }, select: { labelId: true } })
			if (!epic) return []
			const stories = await prisma.story.findMany({
				where: { projectId, state: 'accepted', labels: { some: { labelId: epic.labelId } } },
				orderBy: [{ acceptedAt: 'desc' }, { updatedAt: 'desc' }],
			})
			return toListStories(prisma, stories)
		},

		/** Grouped, as count() goes through each story's row where this reads only the index. */
		async countAccepted(): Promise<number> {
			const [group] = await prisma.story.groupBy({
				by: ['state'],
				where: { projectId, state: 'accepted' },
				_count: { _all: true },
			})
			return group?._count._all ?? 0
		},

		/** Every accepted story there is, up to tens of thousands: only for Done. Velocity has recentAccepts */
		async getAcceptedPoints(): Promise<Array<{ type: string; points: number | null; acceptedAt: Date }>> {
			const rows = await prisma.story.findMany({
				where: { projectId, state: 'accepted' },
				select: { type: true, points: true, acceptedAt: true, updatedAt: true },
			})
			return rows.map(r => ({ type: r.type, points: r.points, acceptedAt: r.acceptedAt ?? r.updatedAt }))
		},

		async getStoryById(id: string): Promise<Story | undefined> {
			// Use findFirst with projectId in where clause to combine lookup and ownership check
			const [team, records, comments, blockers] = await Promise.all([
				loadTeam(prisma, projectId),
				prisma.story.findFirst({ where: { id, projectId } }).then(row => withRelations(prisma, row ? [row] : [])),
				commentRecords(prisma, id),
				storyBlockers(prisma, [id]),
			])
			const story = records.at(0)
			return story && withBlockers([mapStory({ ...story, comments }, team)], blockers)[0]
		},

		/** The story a link names, as a list shows it. */
		async getLinkedStory(link: StoryParam): Promise<Story | undefined> {
			// Past the column's range there is nothing to find, and asking would throw
			if ('number' in link && link.number > 2 ** 31 - 1) return undefined
			const where = 'number' in link ? { projectId, number: link.number } : { projectId, id: link.id }
			const story = await prisma.story.findFirst({ where })
			return story ? (await listStoriesWithBlockers(prisma, [story]))[0] : undefined
		},

		/** The descriptions of those of these stories that are in this project. */
		async getDescriptions(ids: readonly string[]): Promise<StoryDescription[]> {
			// By id alone: asked for the project too, SQLite can go through all of its stories instead of these
			const rows = await readChunks(ids, chunk =>
				prisma.story.findMany({
					where: { id: { in: chunk } },
					select: { id: true, projectId: true, updatedAt: true, description: true },
				}),
			)
			return rows.filter(row => row.projectId === projectId).map(descriptionOf)
		},

		// Lightweight lookup for transition validation
		getStoryState: readState,

		/** What this request changed of a story's state or place, for a person to undo; null for nothing. */
		undoStep: () => undoStep,

		/** The iteration in progress today, numbered from 1 at the project's start. */
		async currentIteration(): Promise<number> {
			const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: CALENDAR_SELECT })
			return iterationNumberAt(projectCalendar(project), new Date())
		},

		// Get comments for a story (lazy-loaded when story is expanded)
		async getStoryComments(storyId: string, { isPublic = false }: { isPublic?: boolean } = {}): Promise<Comment[]> {
			const [story, comments, team] = await Promise.all([
				// Verify story belongs to this project
				prisma.story.findFirst({ where: { id: storyId, projectId }, select: { id: true } }),
				commentRecords(prisma, storyId),
				isPublic ? null : loadTeam(prisma, projectId),
			])
			if (!story) return []
			if (!team) return visitorComments(comments).map(mapPublicComment)
			return comments.map(c => mapComment(c, team))
		},

		/** Newest first; empty for a story outside this project. */
		async getStoryHistory(
			storyId: string,
			take: number,
			{ moves = true, blockers = true }: { moves?: boolean; blockers?: boolean } = {},
		): Promise<NamedEvent[]> {
			const left = [...(moves ? [] : ['position']), ...(blockers ? [] : ['blocker'])]
			const [story, events] = await Promise.all([
				prisma.story.findFirst({ where: { id: storyId, projectId }, select: { id: true } }),
				prisma.storyEvent.findMany({
					where: { storyId, field: { notIn: left } },
					orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
					take,
					select: EVENT_SELECT,
				}),
			])
			if (!story) return []
			return withActors(prisma, projectId, events)
		},

		/** The newest changes and, counted apart so a run of reordering hides none of them, the newest moves; newest first. */
		async getNewestHistory(storyId: string, take: { changes: number; moves: number }): Promise<NamedEvent[]> {
			const newest = (field: Prisma.StringFilter | string, count: number) =>
				prisma.storyEvent.findMany({
					where: { storyId, field },
					orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
					take: count,
					select: EVENT_SELECT,
				})
			const [story, changes, moves] = await Promise.all([
				prisma.story.findFirst({ where: { id: storyId, projectId }, select: { id: true } }),
				newest({ not: 'position' }, take.changes),
				newest('position', take.moves),
			])
			if (!story) return []
			const events = [...changes, ...moves].sort(
				(a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1),
			)
			return withActors(prisma, projectId, events)
		},

		/** Every story's changes but moves within a list, newest first, from just after `before` on. */
		async getActivity(take: number, before?: { at: Date; id: string }) {
			// The story's project too: an edit racing a move can be recorded under the old one
			const where: Prisma.StoryEventWhereInput = { projectId, story: { projectId }, field: { not: 'position' } }
			if (before) {
				where.createdAt = { lte: before.at }
				where.OR = [{ createdAt: { lt: before.at } }, { id: { lt: before.id } }]
			}
			const events = await prisma.storyEvent.findMany({
				where,
				orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
				take,
				select: { ...EVENT_SELECT, story: { select: { id: true, number: true, title: true } } },
			})
			return withActors(prisma, projectId, events)
		},

		/** One event, only while its story is in this project. */
		async getStoryEvent(eventId: string): Promise<(StoredEvent & { storyId: string }) | undefined> {
			const event = await prisma.storyEvent.findFirst({
				where: { id: eventId, story: { projectId } },
				select: EVENT_SELECT,
			})
			return event ?? undefined
		},

		estimateRules: () => loadEstimateRules(prisma, projectId),

		// Stories - mutation methods
		// Numbers come from a per-project counter, so deleting the newest story never frees its number
		async createStory(data: NewStory): Promise<Story> {
			const id = data.id ?? crypto.randomUUID()
			const team = await loadTeam(prisma, projectId)
			const created = await createWithRetry(async () => {
				const [column, number] = await Promise.all([
					prisma.story.findMany({
						where: {
							projectId,
							state: data.state === 'unscheduled' ? 'unscheduled' : { in: [...CURRENT_COLUMN_STATES] },
						},
						select: { id: true, number: true, position: true, state: true },
					}),
					reserveStoryNumber(prisma, projectId),
				])
				// Work in progress goes where a transition would put it; unstarted and icebox stories join the end
				const position =
					data.state !== 'unstarted' && isCurrentColumnState(data.state)
						? transitionPosition(
								column.map(s => ({ ...s, state: s.state as StoryState })),
								data.state,
							)
						: appendPosition(column, number)

				const story = await prisma.story.create({
					data: {
						id,
						number,
						projectId,
						title: data.title,
						description: data.description,
						type: data.type,
						state: data.state,
						points: data.points,
						priority: data.priority,
						iteration: data.iteration,
						position,
						deadline: data.deadline,
						finishedAt: isWaiting(data.state) ? new Date() : null,
						requestedById: actorUserId,
						labels: {
							create: data.labels.map(label => ({ label: { connect: { id: label.id } } })),
						},
					},
					include: {
						labels: { include: { label: true } },
						comments: COMMENTS_INCLUDE,
						...PRESENCE_INCLUDE,
					},
				})
				return mapStory(story, team)
			})
			changed()
			await recordChanges(created.id, [{ field: 'created', oldValue: null, newValue: created.title }])
			return created
		},

		// State, iteration and position go through applyStoryState / reorderStory, never here
		async updateStory(id: string, updates: StoryEdits): Promise<Story | undefined> {
			// Handle label updates separately - labels require special handling
			const { labels, ...otherUpdates } = updates

			// Build update data for non-label fields
			const updateData: Omit<StoryEdits, 'labels'> & { updatedAt: Date } = {
				...otherUpdates,
				updatedAt: new Date(),
			}

			// The values before the write, so history records what changed
			const before = await prisma.story.findFirst({
				where: { id, projectId },
				select: { ...FIELD_VALUES_SELECT, labels: { select: { label: { select: { name: true } } } } },
			})
			if (!before) return undefined

			// updateMany with projectId keeps the ownership check in the write
			const result = await prisma.story.updateMany({
				where: { id, projectId },
				data: updateData,
			})

			// If no rows were updated, story doesn't exist or doesn't belong to this project
			if (result.count === 0) {
				return undefined
			}

			// If labels are being updated, handle them separately
			if (labels !== undefined) {
				// Delete all existing labels for this story
				await prisma.storyLabel.deleteMany({
					where: { storyId: id },
				})
				// Create new label associations
				if (labels.length > 0) {
					await prisma.storyLabel.createMany({
						data: labels.map(label => ({
							storyId: id,
							labelId: label.id,
						})),
					})
				}
			}
			changed()

			const changes = fieldChanges(before, otherUpdates)
			if (labels !== undefined) {
				changes.push(
					...labelChanges(
						before.labels.map(l => l.label.name),
						labels.map(l => l.name),
					),
				)
			}
			await recordChanges(id, changes)

			// Fetch and return the updated story
			return this.getStoryById(id)
		},

		/** Sets or clears the typed note; with versions, only over one of them ('' for none). */
		async setBlockedReason(
			id: string,
			reason: string | null,
			versions?: readonly string[],
		): Promise<'ok' | 'notFound' | 'conflict'> {
			if (versions === undefined) return (await this.updateStory(id, { blockedReason: reason })) ? 'ok' : 'notFound'
			for (let attempt = 0; attempt < 3; attempt++) {
				const story = await prisma.story.findFirst({ where: { id, projectId }, select: { blockedReason: true } })
				if (!story) return 'notFound'
				const { blockedReason: stored } = story
				if (stored === reason) return 'ok'
				if (savedVersion('note', versions, stored ?? '') === undefined) return 'conflict'
				const result = await prisma.story.updateMany({
					where: { id, projectId, blockedReason: stored },
					data: { blockedReason: reason, updatedAt: new Date() },
				})
				if (result.count === 0) continue
				changed()
				await recordChanges(id, [{ field: 'blockedReason', oldValue: stored, newValue: reason }])
				return 'ok'
			}
			return 'conflict'
		},

		// Compare-and-swap on the stored description, so concurrent ticks and edits never overwrite each other
		async toggleTask(id: string, line: number, done: boolean, text: string): Promise<TaskToggleResult> {
			for (let attempt = 0; attempt < 3; attempt++) {
				const story = await prisma.story.findFirst({ where: { id, projectId }, select: { description: true } })
				if (!story) return { status: 'notFound' }
				const task = parseTasks(story.description).find(t => t.line === line)
				if (!task || task.text !== text) return { status: 'conflict' }
				if (task.done === done) return { status: 'ok', description: story.description }
				const description = setTaskDone(story.description, line, done)
				const result = await prisma.story.updateMany({
					where: { id, projectId, description: story.description },
					data: { description, updatedAt: new Date() },
				})
				if (result.count > 0) {
					changed()
					await recordChanges(id, [{ field: 'description', oldValue: story.description, newValue: description }])
					return { status: 'ok', description }
				}
			}
			return { status: 'conflict' }
		},

		// Saves edits of the title, description or both in one write, keeping ticks saved meanwhile; refused over anyone else's edit
		async editText(id: string, edits: TextEdits): Promise<'ok' | 'notFound' | 'conflict'> {
			for (let attempt = 0; attempt < 3; attempt++) {
				const story = await prisma.story.findFirst({ where: { id, projectId }, select: { title: true, description: true } })
				if (!story) return 'notFound'
				const from: Partial<typeof story> = {}
				const to: Partial<typeof story> = {}
				const changes: StoryChange[] = []
				for (const field of ['title', 'description'] as const) {
					const edit = edits[field]
					const stored = story[field]
					if (!edit || edit.text === stored) continue
					const base = savedVersion(field, [edit.text, ...edit.versions], stored)
					if (base === undefined) return 'conflict'
					const next = field === 'description' ? keepTheirTicks(base, stored, edit.text) : edit.text
					if (next === stored) continue
					from[field] = stored
					to[field] = next
					changes.push({ field, oldValue: stored, newValue: next })
				}
				if (changes.length === 0) return 'ok'
				const result = await prisma.story.updateMany({
					where: { id, projectId, ...from },
					data: { ...to, updatedAt: new Date() },
				})
				if (result.count > 0) {
					changed()
					await recordChanges(id, changes)
					return 'ok'
				}
			}
			return 'conflict'
		},

		async deleteStory(id: string): Promise<boolean> {
			try {
				const [snapshots, waiting] = await Promise.all([
					storySnapshots(prisma, projectId, [id]),
					storiesWaitingFor(prisma, projectId, id),
				])
				const story = snapshots.get(id)
				// Use deleteMany with projectId in where clause to combine ownership check with delete
				const result = await prisma.story.deleteMany({
					where: { id, projectId },
				})
				if (result.count > 0) changed()
				if (result.count > 0 && story) {
					queueWebhook(prisma, projectId, actor, { kind: 'deleted', story })
					// Its blocker rows went with it
					await recordRemovals(prisma, actor, projectId, waiting, blockerRemoved(story.number))
				}
				return result.count > 0
			} catch {
				return false
			}
		},

		// Lightweight update - doesn't fetch story back (for operations where we just need success/fail)
		async updateStoryFields(
			id: string,
			fields: {
				state?: StoryState
				position?: number
				iteration?: number | null
				priority?: boolean
				acceptedAt?: Date | null
			},
			/** Only while the story is still in this state; false when it isn't. A closed one is moved only by naming it here */
			onlyFrom?: StoryState,
			/** Where it stood, for a move */
			near?: StoryNear,
		): Promise<boolean> {
			const isMove = fields.state !== undefined || fields.position !== undefined || fields.iteration !== undefined
			// Leaving accepted clears the acceptance date so velocity stops counting it
			const acceptedAt = fields.state !== undefined && fields.state !== 'accepted' ? null : fields.acceptedAt
			const isAllowed = (state: StoryState) =>
				(onlyFrom === undefined ? !isMove || state !== 'closed' : state === onlyFrom) && (!movesFrom || movesFrom.includes(state))
			for (let attempt = 0; attempt < STATE_ATTEMPTS; attempt++) {
				const before = (isMove && attempt === 0 ? known.get(id) : undefined) ?? (await readState(id))
				if (!before || !isAllowed(before.state)) return false
				const now = new Date()
				const to = fields.state ?? before.state
				const moves =
					personId === null
						? null
						: withMove(before.recentMoves, { id: changeId, by: personId, to, at: now, before: placeValues(before), near })
				const written = {
					...fields,
					acceptedAt,
					...startStamp(fields.state, actorKeyId, now),
					finishedAt: finishStamp(before, fields.state, now),
					rejectedAt: rejectStamp(before.state, fields.state, now),
					recentMoves: !isMove ? undefined : moves === null ? sealedMoves() : storeMoves(moves),
				}
				const result = await prisma.story.updateMany({
					// Only over what was just read, so history and an undo have what this really replaced
					where: { id, projectId, state: before.state, recentMoves: isMove ? before.recentMoves : undefined },
					data: { ...written, updatedAt: now },
				})
				if (result.count === 0) continue
				changed()
				known.set(id, overwrite(before, { ...written, updatedAt: now }))
				if (isMove && moves) {
					const { number, title } = before
					undoStep = { id: changeId, projectId, storyId: id, number, title, from: moves[0].before.state, to }
				}
				await recordChanges(id, stateChanges(before, fields))
				// A move between projects re-places the story; only a real start takes ownership
				if (record && fields.state === 'started' && before.state !== 'started') {
					await ownIfUnowned(prisma, actor, projectId, id, now)
				}
				return true
			}
			throw new StoryBusyError()
		},

		/**
		 * Puts back what this person's change of state or place replaced, while nothing has changed either since. Being undone, it
		 * leaves the change before it as the last one, which can then be undone too. `isThere` says whether its old place still is.
		 */
		async undoMove(
			id: string,
			moveId: string,
			isThere: (move: StoryMoveRecord) => Promise<boolean>,
		): Promise<{ from: StoredState; to: StoryPlaceValues } | UndoRefusal> {
			for (let attempt = 0; attempt < STATE_ATTEMPTS; attempt++) {
				const story = await readState(id)
				if (!story) return 'gone'
				const [move, ...earlier] = readMoves(story.recentMoves)
				if (!move || move.id !== moveId || move.by !== personId || move.to !== story.state) return 'changed'
				if (!(await isThere(move))) return 'changed'
				const { startedByKeyId } = move.before
				// A key revoked since can't be named again
				const hasKey = startedByKeyId !== null && (await prisma.apiKey.count({ where: { id: startedByKeyId } })) > 0
				const to = { ...move.before, startedByKeyId: hasKey ? startedByKeyId : null }
				const { count } = await prisma.story.updateMany({
					where: { id, projectId, state: story.state, recentMoves: story.recentMoves },
					data: { ...to, recentMoves: storeMoves(earlier), updatedAt: new Date() },
				})
				if (count === 0) continue
				changed()
				const changes = stateChanges(story, { state: to.state })
				if (move.to === 'started') {
					// The owner a start added has its time; one added by hand has another
					const owner = await prisma.storyOwner.deleteMany({ where: { storyId: id, userId: move.by, createdAt: move.at } })
					if (owner.count > 0) changes.push({ field: 'owner', oldValue: actor.label, newValue: null })
				}
				await recordChanges(id, changes)
				return { from: story, to }
			}
			throw new StoryBusyError()
		},

		/** Sets the proof link unless the story has one. */
		async addProof(id: string, proofUrl: string): Promise<void> {
			const added = await prisma.story.updateMany({
				where: { id, projectId, proofUrl: null },
				data: { proofUrl, updatedAt: new Date() },
			})
			if (added.count === 0) return
			changed()
			await recordChanges(id, [{ field: 'proofUrl', oldValue: null, newValue: proofUrl }])
		},

		/** Replaces the owners; the caller has resolved them to people who may own stories here. */
		async setOwners(id: string, owners: ReadonlyArray<{ userId: string; email: string }>): Promise<boolean> {
			const story = await prisma.story.findFirst({ where: { id, projectId }, select: { id: true } })
			if (!story) return false
			const changes = await replaceOwners(prisma, projectId, id, owners)
			if (changes.length > 0) changed()
			await recordChanges(id, changes)
			return true
		},

		/** Adds one owner to the saved ones, so it never undoes a change the sender hadn't seen; null when the story isn't here. */
		async addOwner(id: string, userId: string): Promise<OwnerAdd | null> {
			const story = await prisma.story.findFirst({ where: { id, projectId }, select: { id: true } })
			if (!story) return null
			const added = await addOwner(prisma, projectId, id, userId)
			if (added.ok && added.changes.length > 0) {
				changed()
				await recordChanges(id, added.changes)
			}
			return added
		},

		/** Takes one owner off the story, leaving the others; false when the story isn't here. */
		async removeOwner(id: string, userId: string): Promise<boolean> {
			const story = await prisma.story.findFirst({ where: { id, projectId }, select: { id: true } })
			if (!story) return false
			const changes = await removeOwner(prisma, id, userId)
			if (changes.length > 0) {
				changed()
				await recordChanges(id, changes)
			}
			return true
		},

		/** Checks a change to what a story waits for, writing nothing, so a caller with more to save can stop before it does. */
		planBlockers: (id: string, change: Parameters<typeof planBlockers>[3]) => planBlockers(prisma, projectId, id, change),

		/** Saves what planBlockers allowed. */
		async applyBlockers(id: string, plan: BlockerPlan): Promise<{ ok: true } | BlockerRefusal> {
			const result = await applyBlockers(prisma, projectId, id, plan)
			// Refused after writing too: a board may have loaded meanwhile
			if (plan.add.length > 0 || plan.remove.length > 0) changed()
			if (!result.ok) return result
			await recordChanges(id, result.changes)
			return { ok: true }
		},

		/** Makes a story wait for another one here, named by its id or number. */
		async addBlocker(id: string, blocker: StoryParam): Promise<{ ok: true } | BlockerRefusal> {
			const plan = await this.planBlockers(id, { add: blocker })
			return plan.ok ? this.applyBlockers(id, plan) : plan
		},

		/** Stops a story waiting for another; fine when it already doesn't. False when the story isn't here. */
		async removeBlocker(id: string, blockerId: string): Promise<boolean> {
			const story = await this.getStoryState(id)
			if (!story) return false
			const blocker = (await storyBlockers(prisma, [id])).get(id)?.find(b => b.id === blockerId)
			if (blocker) await this.applyBlockers(id, { ok: true, add: [], remove: [blocker] })
			return true
		},

		/** The caller has checked the requester is on the project. */
		async setRequester(id: string, requester: { userId: string; email: string }): Promise<boolean> {
			const before = await prisma.story.findFirst({
				where: { id, projectId },
				select: { requestedById: true, requestedBy: { select: { email: true } } },
			})
			if (!before) return false
			if (before.requestedById === requester.userId) return true
			await prisma.story.updateMany({
				where: { id, projectId },
				data: { requestedById: requester.userId, updatedAt: new Date() },
			})
			changed()
			await recordChanges(id, [{ field: 'requester', oldValue: before.requestedBy?.email ?? null, newValue: requester.email }])
			return true
		},

		async positionAfterTransition(id: string, target: StoryState): Promise<number> {
			const column = await prisma.story.findMany({
				where: { projectId, id: { not: id }, state: { in: [...CURRENT_COLUMN_STATES] } },
				select: { id: true, number: true, position: true, state: true },
			})
			return transitionPosition(
				column.map(s => ({ ...s, state: s.state as StoryState })),
				target,
			)
		},

		async endOfColumn(column: 'current' | 'icebox', excludeId: string): Promise<number> {
			const [stories, story] = await Promise.all([
				prisma.story.findMany({
					where: {
						projectId,
						id: { not: excludeId },
						state: column === 'icebox' ? 'unscheduled' : { in: [...CURRENT_COLUMN_STATES] },
					},
					select: { position: true },
				}),
				prisma.story.findUnique({ where: { id: excludeId }, select: { number: true } }),
			])
			return appendPosition(stories, story?.number ?? 0)
		},

		// State transitions; use applyStoryState from callers so the iteration stays consistent
		async startStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'started', position: await this.positionAfterTransition(id, 'started') })
		},

		async finishStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'finished', position: await this.positionAfterTransition(id, 'finished') })
		},

		async deliverStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'delivered', position: await this.positionAfterTransition(id, 'delivered') })
		},

		async acceptStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'accepted', acceptedAt: new Date(), iteration: await this.currentIteration() })
		},

		async rejectStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'rejected', position: await this.positionAfterTransition(id, 'rejected') })
		},

		async moveToIcebox(id: string): Promise<boolean> {
			const position = await this.endOfColumn('icebox', id)
			return this.updateStoryFields(id, { state: 'unscheduled', iteration: null, position })
		},

		/**
		 * "We're not doing this", with a comment when given: both are saved or neither. D1 has no transactions, so the comment goes in
		 * first and comes out again if the close doesn't land. Its place and iteration stay, for an undo.
		 */
		async closeStory(id: string, comment?: string): Promise<'ok' | CloseRefusal> {
			const refusal = (story: { state: StoryState } | undefined): CloseRefusal | null =>
				!story ? 'notFound' : story.state === 'accepted' || story.state === 'closed' ? story.state : null
			let story = await this.getStoryState(id)
			const refused = refusal(story)
			if (refused) return refused
			const saved = comment === undefined ? null : await saveComment(id, comment)
			let result: 'ok' | CloseRefusal = 'busy'
			try {
				// Someone may move it meanwhile, and history needs the state this really replaced
				for (let attempt = 0; attempt < 3 && story && result === 'busy'; attempt++) {
					if (await this.updateStoryFields(id, { state: 'closed' }, story.state)) result = 'ok'
					else {
						story = await this.getStoryState(id)
						result = refusal(story) ?? 'busy'
					}
				}
			} catch (error) {
				// The close may have landed with its answer lost. Unsure, keep the comment: a spare one is better than a lost one
				const now = saved && (await this.getStoryState(id).catch(() => 'unknown' as const))
				if (saved && (now === 'unknown' || now?.state === 'closed')) commentAdded(id, saved)
				else if (saved) await prisma.comment.deleteMany({ where: { id: saved.id } })
				throw error
			}
			if (saved && result === 'ok') commentAdded(id, saved)
			else if (saved) await prisma.comment.deleteMany({ where: { id: saved.id } })
			return result
		},

		/** Back into the icebox, or to the state an undo names. One closed from there gets its old place back. */
		async reopenStory(id: string, to: Exclude<StoryState, 'accepted' | 'closed'> = 'unscheduled'): Promise<boolean> {
			const story = await this.getStoryState(id)
			if (story?.state !== 'closed') return false
			const fields: { state: StoryState; iteration?: number | null; position?: number } = { state: to }
			if (to === 'unscheduled' && story.iteration !== null) {
				fields.iteration = null
				fields.position = await this.endOfColumn('icebox', id)
			} else if (to !== 'unscheduled' && story.iteration === null) {
				fields.iteration = await this.currentIteration()
				fields.position = await this.positionAfterTransition(id, to)
			}
			return this.updateStoryFields(id, fields, 'closed')
		},

		/** Out of the icebox to the bottom of the backlog, as unstarted. */
		async scheduleStory(id: string): Promise<boolean> {
			const [position, iteration] = await Promise.all([this.endOfColumn('current', id), this.currentIteration()])
			return this.updateStoryFields(id, { state: 'unstarted', iteration, position })
		},

		// Into the icebox resets to unscheduled, as Pivotal does; out of it schedules into the current iteration. Accepted is locked.
		async reorderStory(
			id: string,
			position: number,
			column: 'current' | 'icebox',
			near?: StoryNear,
		): Promise<{ ok: true; from: StoryState } | { error: string; status: number }> {
			for (let attempt = 0; attempt < 3; attempt++) {
				const story = await this.getStoryState(id)
				if (!story) return { error: 'Story not found', status: 404 }
				if (story.state === 'accepted') return { error: 'Accepted stories cannot be moved', status: 400 }
				if (story.state === 'closed') return { error: 'This story is closed. Reopen it first.', status: 400 }

				const fields: Parameters<typeof this.updateStoryFields>[1] = { position }
				if (column === 'icebox') {
					fields.iteration = null
					fields.state = 'unscheduled'
				} else if (story.state === 'unscheduled' || story.iteration === null) {
					fields.iteration = await this.currentIteration()
					fields.state = story.state === 'unscheduled' ? 'unstarted' : story.state
				}
				// Started or accepted since the read: look again rather than put it back
				if (await this.updateStoryFields(id, fields, story.state, near)) return { ok: true, from: story.state }
			}
			return { error: 'Someone else is changing this story. Try again.', status: 409 }
		},

		/** A move within its list; one that changed the state is in history as that. */
		recordMove: (move: StoryMove) => (record ? recordMove(prisma, actor, projectId, move) : Promise.resolve()),

		/** Room for a story between two neighbours with none, moving only the crowded ones; `peers` is their list from `below` on, in order, the moving one included. */
		async makeRoomBetween(
			movingId: string,
			above: { position: number },
			below: { number: number; position: number; state: StoryState },
			peers: ReadonlyArray<{ position: number }>,
		): Promise<void> {
			const states = isWorkInProgress(below.state) ? [...WORK_IN_PROGRESS_STATES] : [below.state]
			const moves = spreadBelow(
				above.position,
				peers.map(s => s.position),
			)
			for (const { from, to } of moves) {
				const { count } = await prisma.story.updateMany({
					// Equal positions stand in number order, so only below and what follows it move
					where: {
						projectId,
						state: { in: states },
						position: from,
						number: from === below.position ? { gte: below.number } : undefined,
						// Checked in the save itself: never past a story someone has since put in the way
						project: { stories: { none: { id: { not: movingId }, state: { in: states }, position: { gt: from, lte: to } } } },
					},
					data: { position: to },
				})
				// Someone else moved it first, so the rest was worked out from an old order
				if (count === 0) return
				changed()
			}
		},

		// Toggle priority - returns boolean since we don't need story back
		async togglePriority(id: string): Promise<boolean> {
			// Use lightweight state lookup instead of full story fetch
			const storyState = await this.getStoryState(id)
			if (!storyState) return false
			return this.updateStoryFields(id, { priority: !storyState.priority })
		},

		// Labels
		async getAllLabels(): Promise<Label[]> {
			const labels = await prisma.label.findMany({
				where: { projectId },
				orderBy: { name: 'asc' },
			})

			return labels.map(l => ({
				id: l.id,
				name: l.name,
				color: l.color,
			}))
		},

		async getLabelById(id: string): Promise<Label | undefined> {
			const label = await prisma.label.findUnique({
				where: { id },
			})

			if (!label || label.projectId !== projectId) {
				return undefined
			}

			return {
				id: label.id,
				name: label.name,
				color: label.color,
			}
		},

		// Case-insensitive match so "UI" and "ui" don't become two labels
		async findOrCreateLabel(name: string): Promise<Label> {
			const labels = await this.getAllLabels()
			const existing = findLabelByName(labels, name)
			if (existing) return existing
			const clean = normaliseLabelName(name)
			const label = await prisma.label.create({
				data: { projectId, name: clean, color: defaultLabelColor(clean) },
				select: { id: true, name: true, color: true },
			})
			changed()
			return label
		},

		async addLabelToStory(storyId: string, labelId: string): Promise<Story | undefined> {
			const [story, label] = await Promise.all([this.getStoryById(storyId), this.getLabelById(labelId)])

			if (!story || !label) return undefined
			if (story.labels.some(l => l.id === labelId)) return story

			// Add label via StoryLabel join table
			try {
				await prisma.storyLabel.create({ data: { storyId, labelId } })
			} catch (error) {
				// The same add sent twice: the other one saved it
				if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return this.getStoryById(storyId)
				throw error
			}
			changed()
			await recordChanges(storyId, [{ field: 'label', oldValue: null, newValue: label.name }])

			return this.getStoryById(storyId)
		},

		async removeLabelFromStory(storyId: string, labelId: string): Promise<Story | undefined> {
			const story = await this.getStoryById(storyId)
			if (!story) return undefined

			// deleteMany so a double click doesn't throw on the second request
			const removed = await prisma.storyLabel.deleteMany({ where: { storyId, labelId } })
			changed()
			const label = story.labels.find(l => l.id === labelId)
			if (removed.count > 0 && label) await recordChanges(storyId, [{ field: 'label', oldValue: label.name, newValue: null }])

			return this.getStoryById(storyId)
		},

		// Comments
		async addComment(storyId: string, content: string): Promise<Comment> {
			const comment = await saveComment(storyId, content)
			commentAdded(storyId, comment)
			return mapComment(comment, await loadTeam(prisma, projectId))
		},

		async deleteComment(commentId: string): Promise<boolean> {
			try {
				await prisma.comment.delete({
					where: { id: commentId },
				})
				changed()
				return true
			} catch {
				return false
			}
		},
	}
}
