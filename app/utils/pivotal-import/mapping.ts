import { BLOCKED_REASON_MAX } from '../blocked'
import { MAX_BLOCKERS, waitChain } from '../blockers'
import { normaliseLabelName } from '../label-colors'
import { importedPivotalId, pivotalIdArg } from '../pivotal-id'
import { matchesMember, MAX_OWNERS } from '../owners'
import { isProofUrl } from '../proof-url'
import { DEFAULT_POINT_SCALE, isOnScale, scaleValues, type PointScale } from '../project-settings'
import { columnOfState, isCurrentColumnState, isSettled } from '../story-position'
import type { StoryState, StoryType } from '../tracker-db.server'
import { rewriteStoryLinks } from './links'
import type { PivotalStory } from './pivotal'

export interface ImportComment {
	content: string
	/** ISO; null when the export had no date */
	createdAt: string | null
}

export interface ImportStory {
	/** Its number on the new board, known up front so other stories' text can name it */
	number: number
	pivotalId: string | null
	title: string
	description: string
	type: StoryType
	state: StoryState
	points: number | null
	priority: boolean
	position: number
	/** YYYY-MM-DD, releases only */
	deadline: string | null
	createdAt: string | null
	acceptedAt: string | null
	blockedReason: string | null
	/** Numbers of the stories in the file it waits for */
	blockedBy: number[]
	/** Pivotal's Pull Request column */
	proofUrl: string | null
	labels: string[]
	comments: ImportComment[]
	/** Pivotal's Requested By when it names someone on the project; otherwise it stays in the description */
	requestedBy: string | null
	/** Pivotal's Owned By names that match someone on the project */
	ownedBy: string[]
}

export interface ImportSummary {
	stories: number
	labels: number
	comments: number
	/** Estimates rounded up onto the chosen scale (13 became 8) */
	estimatesAdjusted: number
	/** Deadlines in an opentracker export that are no real date */
	deadlinesDropped: number
	epics: number
	/** Links in descriptions and comments to Pivotal stories that are in the file */
	links: number
}

/** An epic row, named by its label here. */
export interface ImportEpic {
	label: string
	description: string
	createdAt: string | null
}

export interface ImportPlan {
	/** ISO start of Pivotal's iteration 1, so imported iteration numbers line up; null keeps the creation date */
	projectStart: string | null
	iterationLength: number | null
	/** Average accepted points over the last 3 finished Pivotal iterations, on our scale */
	velocity: number | null
	pointScale: PointScale
	/** On when the export estimates any bug or chore */
	estimateBugsAndChores: boolean
	labels: string[]
	/** In the file's order */
	epics: ImportEpic[]
	/** Oldest first, numbered from 1 */
	stories: ImportStory[]
	summary: ImportSummary
}

const DAY_MS = 24 * 60 * 60 * 1000
// The import's label length limit
const LABEL_MAX = 100
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function formatDay(date: Date): string {
	return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`
}

export type EstimateChange = 'none' | 'adjusted'

/** Round up to the next value on the scale; anything above its top is its top. */
export function mapEstimate(
	estimate: number | null,
	type: StoryType,
	scale: PointScale = DEFAULT_POINT_SCALE,
): { points: number | null; change: EstimateChange } {
	if (estimate === null || type === 'release') return { points: null, change: 'none' }
	const values = scaleValues(scale)
	const points = values.find(value => value >= estimate) ?? values[values.length - 1]
	return { points, change: points === estimate ? 'none' : 'adjusted' }
}

// On a tie the earlier scale wins: powers of 2 is the default, Fibonacci was Pivotal's
const SCALE_PREFERENCE: readonly PointScale[] = ['powers', 'fibonacci', 'linear']

/** The scale the export's estimates fit with the fewest changes. */
export function fitPointScale(estimates: ReadonlyArray<number>): PointScale {
	const misses = (scale: PointScale) => estimates.filter(estimate => !isOnScale(estimate, scale)).length
	return SCALE_PREFERENCE.reduce((best, scale) => (misses(scale) < misses(best) ? scale : best))
}

/** "p0 - Critical" and "p1 - High" become the priority flag. */
export function isHighPriority(priority: string): boolean {
	return /^p[01]\b/i.test(priority.trim())
}

/** Pivotal names exports like "my_project_20250417_0623.csv". */
export function projectNameFromFileName(fileName: string): string {
	const base = fileName
		.replace(/\.csv$/i, '')
		.replace(/[_ -]\d{8}(?:[_ -]\d{4,6})?$/, '')
		.replace(/_/g, ' ')
		.trim()
	return base || 'Pivotal import'
}

/** Pivotal's newest Pull Request link becomes the story's proof link; any others stay in the description. */
export function importProofUrl(story: Pick<PivotalStory, 'pullRequests'>): string | null {
	return [...story.pullRequests].reverse().find(isProofUrl) ?? null
}

/** The story body plus a short section with what has no field of its own here. */
/** Rewrites Pivotal ids ("#187000109") in blocker text to the story numbers they get here; other ids stay as written. */
export type StoryRefs = (text: string) => string

export function storyRefs(numberByPivotalId: ReadonlyMap<string, number>): StoryRefs {
	return text =>
		text.replace(/#(\d+)\b/g, (match, id: string) => {
			const number = numberByPivotalId.get(id)
			return number === undefined ? match : `TR-${number}`
		})
}

const keepRefs: StoryRefs = text => text

// A blocker that is a story and nothing else; more words may name something the story doesn't cover, so those stay a note
const STORY_BLOCKER = /^(?:#|https?:\/\/(?:www\.)?pivotaltracker\.com\/(?:story\/show|n\/projects\/\d+\/stories)\/)(\d+)\/?$/i

type PivotalBlocker = PivotalStory['blockers'][number]

/** Splits a story's blockers into the stories in the file it waits for and the rest, which stay text. Adds the first to `waits`. */
function splitBlockers(
	number: number,
	blockers: readonly PivotalBlocker[],
	storyOf: (fileId: string) => { number: number; isSettled: boolean } | undefined,
	waits: Map<number, number[]>,
): { blockedBy: number[]; rest: PivotalBlocker[] } {
	const blockedBy: number[] = []
	const rest: PivotalBlocker[] = []
	waits.set(number, blockedBy)
	for (const blocker of blockers) {
		const id = STORY_BLOCKER.exec(blocker.text.trim())?.[1]
		const story = id === undefined ? undefined : storyOf(id)
		// Marked resolved by hand before that story was accepted or closed: here it would block again
		if (!story || (blocker.resolved && !story.isSettled)) rest.push(blocker)
		else if (blockedBy.includes(story.number)) continue
		// Also when it is the story itself
		else if (blockedBy.length >= MAX_BLOCKERS || waitChain(waits, story.number, number)) rest.push(blocker)
		else blockedBy.push(story.number)
	}
	return { blockedBy, rest }
}

/** A file opentracker exported links back to itself, so its ids are story numbers there, not Pivotal's. */
const isFromPivotal = (story: Pick<PivotalStory, 'url'>) => !story.url || /pivotaltracker\.com/i.test(story.url)

/** The story's id in Pivotal, if it ever had one. */
function pivotalIdOf(story: PivotalStory): string | null {
	const id = isFromPivotal(story) ? story.id : story.pivotalId
	return pivotalIdArg.safeParse(id).success ? id : importedPivotalId(story.description)
}

export function buildDescription(story: PivotalStory, originalEstimate: number | null, refs = keepRefs): string {
	const facts: string[] = []
	const link = !isFromPivotal(story)
		? ''
		: story.url && story.id
			? `[Pivotal #${story.id}](${story.url})`
			: story.url || (story.id ? `Pivotal #${story.id}` : '')
	if (link) facts.push(link)
	if (story.requestedBy) facts.push(`requested by ${story.requestedBy}`)
	if (story.ownedBy.length > 0) facts.push(`owned by ${joinNames(story.ownedBy)}`)
	if (originalEstimate !== null)
		facts.push(`estimated ${originalEstimate} ${originalEstimate === 1 ? 'point' : 'points'} in Pivotal`)

	const sections: string[] = []
	if (facts.length > 0) sections.push(capitalise(facts.join(', ')) + '.')
	if (story.tasks.length > 0)
		sections.push(['**Tasks**', ...story.tasks.map(t => `- [${t.done ? 'x' : ' '}] ${t.text}`)].join('\n'))
	// Open blockers become the story's blocked reason; resolved ones are kept here as history
	const resolved = story.blockers.filter(b => b.resolved)
	if (resolved.length > 0) sections.push(['**Blockers**', ...resolved.map(b => `- ${refs(b.text)} (resolved)`)].join('\n'))
	const proofUrl = importProofUrl(story)
	const otherPullRequests = story.pullRequests.filter(p => p !== proofUrl)
	if (otherPullRequests.length > 0) sections.push(['**Pull requests**', ...otherPullRequests.map(p => `- ${p}`)].join('\n'))
	if (story.branches.length > 0) sections.push(['**Branches**', ...story.branches.map(b => `- \`${b}\``)].join('\n'))

	const body = story.description.replace(/\r\n?/g, '\n').trim()
	if (sections.length === 0) return body
	return [body, '---', ...sections].filter(Boolean).join('\n\n')
}

/** Unresolved Pivotal blockers, joined into one reason; null when nothing blocks the story. */
export function blockedReason(story: Pick<PivotalStory, 'blockers'>, refs = keepRefs): string | null {
	const open = story.blockers.filter(b => !b.resolved).map(b => refs(b.text))
	if (open.length === 0) return null
	const reason = open.join('; ')
	return reason.length > BLOCKED_REASON_MAX ? `${reason.slice(0, BLOCKED_REASON_MAX - 3)}...` : reason
}

export function buildComment(comment: PivotalStory['comments'][number]): string {
	if (!comment.author || !comment.date) return comment.text
	return `**${comment.author}**, ${formatDay(comment.date)}\n\n${comment.text}`
}

/** Iteration length from the newest iteration's start and end, in whole weeks (Pivotal allowed 1 to 4), and the start of iteration 1. */
export function pivotalCalendar(
	stories: PivotalStory[],
	now: Date,
): { projectStart: Date | null; iterationLength: number | null } {
	let latest: PivotalStory | null = null
	for (const story of stories) {
		if (story.iteration === null || !story.iterationStart) continue
		if (!latest || (latest.iteration ?? 0) < story.iteration) latest = story
	}
	if (!latest || latest.iteration === null || !latest.iterationStart) return { projectStart: null, iterationLength: null }
	const spanDays = latest.iterationEnd
		? Math.round((latest.iterationEnd.getTime() - latest.iterationStart.getTime()) / DAY_MS)
		: null
	const iterationLength = spanDays === null ? null : Math.min(4, Math.max(1, Math.round(spanDays / 7))) * 7
	const start = new Date(latest.iterationStart.getTime() - (latest.iteration - 1) * (iterationLength ?? 7) * DAY_MS)
	return { projectStart: start <= now ? start : null, iterationLength }
}

/** Pivotal's velocity: mean accepted points over the last 3 finished iterations, in mapped points. */
export function pivotalVelocity(
	stories: ReadonlyArray<{ iteration: number | null; state: StoryState; points: number | null }>,
): number | null {
	const accepted = stories.filter(s => s.state === 'accepted' && s.iteration !== null)
	if (accepted.length === 0) return null
	const inProgress = stories.filter(s => isCurrentColumnState(s.state) && s.iteration !== null)
	const current = Math.min(...inProgress.map(s => s.iteration ?? Infinity))
	const lastAccepted = Math.max(...accepted.map(s => s.iteration ?? 0))
	const firstAccepted = Math.min(...accepted.map(s => s.iteration ?? 0))
	const lastFinished = Math.min(lastAccepted, current - 1)
	if (lastFinished < firstAccepted) return null
	const from = Math.max(firstAccepted, lastFinished - 2)
	const total = accepted
		.filter(s => (s.iteration ?? 0) >= from && (s.iteration ?? 0) <= lastFinished)
		.reduce((sum, s) => sum + (s.points ?? 0), 0)
	return Math.min(100, Math.max(1, Math.round(total / (lastFinished - from + 1))))
}

/** One epic per label. Pivotal named an epic apart from its label; a name that differs by more than case opens the description. */
export function importEpics(rows: PivotalStory[]): ImportEpic[] {
	const epics = new Map<string, ImportEpic>()
	for (const row of rows) {
		if (row.type !== 'epic') continue
		const label = row.labels[0] ?? normaliseLabelName(row.title).slice(0, LABEL_MAX).trim()
		if (!label || epics.has(label)) continue
		const title = label.toLowerCase() === row.title.trim().toLowerCase() ? '' : `**${row.title.trim()}**`
		const comments = row.comments.length > 0 ? ['**Comments**', ...row.comments.map(buildComment)] : []
		epics.set(label, {
			label,
			description: [title, buildDescription(row, null), ...comments].filter(Boolean).join('\n\n'),
			createdAt: row.createdAt?.toISOString() ?? null,
		})
	}
	return [...epics.values()]
}

/** memberEmails: who will be on the new project, so their names become owners and requesters instead of a note. */
export function buildImportPlan(pivotal: PivotalStory[], now = new Date(), memberEmails: readonly string[] = []): ImportPlan {
	const isMember = (name: string) => memberEmails.some(email => matchesMember(name, email))
	const summary: ImportSummary = {
		stories: 0,
		labels: 0,
		comments: 0,
		estimatesAdjusted: 0,
		deadlinesDropped: 0,
		epics: 0,
		links: 0,
	}
	const labels = new Set<string>()
	const rows = pivotal.map((story, fileIndex) => ({ story, fileIndex }))

	const storyRows = rows.filter(({ story }) => story.type !== 'epic')
	const numbered = [...storyRows].sort(
		(a, b) =>
			(a.story.createdAt?.getTime() ?? Infinity) - (b.story.createdAt?.getTime() ?? Infinity) || a.fileIndex - b.fileIndex,
	)
	const numberByRow = new Map(numbered.map(({ fileIndex }, i) => [fileIndex, i + 1]))
	const numberByFileId = new Map<string, number>()
	numbered.forEach(({ story }, i) => {
		if (!numberByFileId.has(story.id)) numberByFileId.set(story.id, i + 1)
	})
	const refs = storyRefs(numberByFileId)
	const settledNumbers = new Set(
		storyRows.flatMap(({ story, fileIndex }) => (isSettled(story.state) ? (numberByRow.get(fileIndex) ?? []) : [])),
	)
	const storyOf = (fileId: string) => {
		const number = numberByFileId.get(fileId)
		return number === undefined ? undefined : { number, isSettled: settledNumbers.has(number) }
	}
	const waits = new Map<number, number[]>()

	const epics = importEpics(pivotal)
	for (const { story } of rows) for (const label of story.labels) labels.add(label)
	for (const epic of epics) labels.add(epic.label)

	const typeOf = (story: PivotalStory): StoryType => (story.type === 'epic' ? 'feature' : story.type)
	const estimated = storyRows.filter(({ story }) => story.estimate !== null && typeOf(story) !== 'release')
	const pointScale = fitPointScale(estimated.flatMap(({ story }) => (story.estimate === null ? [] : [story.estimate])))
	const estimateBugsAndChores = estimated.some(({ story }) => typeOf(story) === 'bug' || typeOf(story) === 'chore')

	const mapped = storyRows.map(({ story, fileIndex }) => {
		const type = typeOf(story)
		const { points, change } = mapEstimate(story.estimate, type, pointScale)
		if (change === 'adjusted') summary.estimatesAdjusted++
		const acceptedAt = story.state === 'accepted' ? (story.acceptedAt ?? story.iterationEnd ?? story.createdAt) : null
		const comments = story.comments.map(
			(comment, i): ImportComment => ({
				content: buildComment(comment),
				// Same-day comments keep their order
				createdAt: comment.date ? new Date(comment.date.getTime() + i * 1000).toISOString() : null,
			}),
		)
		summary.comments += comments.length
		const requestedBy = story.requestedBy && isMember(story.requestedBy) ? story.requestedBy : null
		const ownedBy = story.ownedBy.filter(isMember).slice(0, MAX_OWNERS)
		// Only the people who aren't on the project stay as a note
		const number = numberByRow.get(fileIndex) ?? 0
		const { blockedBy, rest } = splitBlockers(number, story.blockers, storyOf, waits)
		const unmatched = {
			...story,
			blockers: rest,
			requestedBy: requestedBy ? '' : story.requestedBy,
			ownedBy: story.ownedBy.filter(n => !isMember(n)),
		}
		const importStory: ImportStory = {
			number,
			title: story.title,
			pivotalId: pivotalIdOf(story),
			description: buildDescription(unmatched, change === 'none' ? null : story.estimate, refs),
			requestedBy,
			ownedBy,
			type,
			state: story.state,
			points,
			priority: isHighPriority(story.priority),
			position: 0,
			deadline: type === 'release' && story.deadline ? story.deadline.toISOString().slice(0, 10) : null,
			createdAt: story.createdAt?.toISOString() ?? null,
			acceptedAt: acceptedAt?.toISOString() ?? null,
			blockedReason: blockedReason({ blockers: rest }, refs),
			blockedBy,
			proofUrl: importProofUrl(story),
			labels: story.labels,
			comments,
		}
		return { importStory, story, fileIndex }
	})

	// Board order: the icebox and Current keep the export's order (Current sorted by Pivotal iteration first), Done by accept date
	const column = (state: StoryState) => columnOfState(state) ?? (state === 'accepted' ? 'done' : 'closed')
	const byColumn = (name: string) => mapped.filter(m => column(m.importStory.state) === name)
	const current = byColumn('current').sort(
		(a, b) => (a.story.iteration ?? Infinity) - (b.story.iteration ?? Infinity) || a.fileIndex - b.fileIndex,
	)
	const done = byColumn('done').sort(
		(a, b) => (a.importStory.acceptedAt ?? '').localeCompare(b.importStory.acceptedAt ?? '') || a.fileIndex - b.fileIndex,
	)
	// Closed ones after the icebox, where one that is reopened goes back to
	for (const list of [[...byColumn('icebox'), ...byColumn('closed')], current, done])
		list.forEach((m, i) => (m.importStory.position = i))

	const calendar = pivotalCalendar(pivotal, now)
	const velocity = pivotalVelocity(
		mapped.map(m => ({ iteration: m.story.iteration, state: m.importStory.state, points: m.importStory.points })),
	)

	summary.stories = mapped.length
	summary.labels = labels.size
	summary.epics = epics.length
	const stories = mapped.map(m => m.importStory).sort((a, b) => a.number - b.number)
	summary.links = linkToImported({ stories, epics }, () => '').links
	return {
		projectStart: calendar.projectStart?.toISOString() ?? null,
		iterationLength: calendar.iterationLength,
		pointScale,
		estimateBugsAndChores,
		velocity,
		labels: [...labels],
		epics,
		stories,
		summary,
	}
}

/** The longest description or comment an import takes. */
export const IMPORT_TEXT_MAX = 200_000

/** The plan's text with links to Pivotal stories that are in the file pointing at their new URL. */
export function linkToImported(
	plan: Pick<ImportPlan, 'stories' | 'epics'>,
	urlOf: (storyNumber: number) => string,
): Pick<ImportPlan, 'stories' | 'epics'> & { links: number } {
	const numbers = new Map<string, number>()
	for (const { pivotalId, number } of plan.stories)
		if (pivotalId !== null && !numbers.has(pivotalId)) numbers.set(pivotalId, number)
	let links = 0
	const linked = (text: string) => {
		const rewritten = rewriteStoryLinks(text, id => {
			const number = numbers.get(id)
			return number === undefined ? undefined : urlOf(number)
		})
		// Over the limit the whole import would be refused, so this text keeps its links to Pivotal
		if (rewritten.text.length > IMPORT_TEXT_MAX) return text
		links += rewritten.links
		return rewritten.text
	}
	const stories = plan.stories.map(story => ({
		...story,
		description: linked(story.description),
		comments: story.comments.map(comment => ({ ...comment, content: linked(comment.content) })),
	}))
	const epics = plan.epics.map(epic => ({ ...epic, description: linked(epic.description) }))
	return { stories, epics, links }
}

function joinNames(names: string[]): string {
	return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function capitalise(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1)
}
