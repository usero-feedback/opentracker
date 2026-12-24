import type { PrismaClient } from '@prisma/client'
import type { StoryBlocker } from '../blockers'
import { projectBlockers, withBlockers } from '../blockers.server'
import { iterationEndDate, iterationStartDate, type IterationCalendar } from '../iterations'
import { listMembers } from '../members.server'
import { OWNERS_INCLUDE } from '../owners.server'
import { storyLink } from '../story-link'
import { isSettled } from '../story-position'
import { escapeFormula } from './csv'

export interface ExportStory {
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
	blockedReason: string | null
	blockers?: StoryBlocker[]
	proofUrl: string | null
	createdAt: Date
	labels: string[]
	comments: Array<{ content: string; createdAt: Date }>
	/** Emails, so an import back here matches them to members */
	requestedBy: string | null
	owners: string[]
}

export interface ExportProject {
	name: string
	/** The board's absolute URL, used for each story's URL column */
	url: string
	calendar: IterationCalendar
}

const csvCell = (raw: string) => {
	const value = escapeFormula(raw)
	return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

export function toCsv(rows: string[][]): string {
	return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

const day = (date: Date) => date.toISOString().slice(0, 10)

const COLUMNS: Record<string, number | undefined> = { unscheduled: 1, accepted: 2, closed: 3 }

/** Board order: Current, the icebox, Done oldest accept first, then closed; the importer rebuilds positions from this order. */
function boardOrder(stories: ExportStory[]): ExportStory[] {
	const column = (s: ExportStory) => COLUMNS[s.state] ?? 0
	const acceptedTime = (s: ExportStory) => s.acceptedAt?.getTime() ?? 0
	return [...stories].sort(
		(a, b) =>
			column(a) - column(b) ||
			(column(a) === 2 ? acceptedTime(a) - acceptedTime(b) : a.position - b.position) ||
			a.number - b.number,
	)
}

/** The note, then each story it waits for by its Id in this file, each with its status. */
function blockersOf(story: ExportStory): Array<[blocker: string, status: string]> {
	const note: Array<[string, string]> = story.blockedReason === null ? [] : [[story.blockedReason, 'unresolved']]
	const waiting = (story.blockers ?? []).map((b): [string, string] => [
		`#${b.number}`,
		isSettled(b.state) ? 'resolved' : 'unresolved',
	])
	return [...note, ...waiting]
}

/** Pivotal Tracker's CSV columns, so the file opens anywhere a Pivotal export does and imports back here unchanged. */
export function exportPivotalCsv(project: ExportProject, stories: ExportStory[]): string {
	const commentColumns = Math.max(0, ...stories.map(s => s.comments.length))
	// Pivotal always had at least one Owned By column
	const ownerColumns = Math.max(1, ...stories.map(s => s.owners.length))
	// Pivotal's columns come once per blocker, and once when there are none
	const blockerColumns = Math.max(1, ...stories.map(s => blockersOf(s).length))
	// Id is the number here, so a story from Pivotal carries its old id in a column of ours
	const hasPivotalIds = stories.some(s => s.pivotalId !== null)
	const header = [
		'Id',
		'Title',
		'Labels',
		'Iteration',
		'Iteration Start',
		'Iteration End',
		'Type',
		'Estimate',
		'Priority',
		'Current State',
		'Created at',
		'Accepted at',
		'Deadline',
		'Requested By',
		'Description',
		'URL',
		...Array.from({ length: ownerColumns }, () => 'Owned By'),
		...Array.from({ length: blockerColumns }, () => ['Blocker', 'Blocker Status']).flat(),
		'Pull Request',
		...(hasPivotalIds ? ['Pivotal Id'] : []),
		...Array.from({ length: commentColumns }, () => 'Comment'),
	]
	const rows = boardOrder(stories).map(story => {
		// Only accepted stories carry an iteration; open work sits in today's iteration wherever it lands
		const iteration = story.state === 'accepted' ? story.iteration : null
		const blockers = blockersOf(story)
		const comments = story.comments.map(c => `${c.content} (${c.createdAt.toISOString()})`)
		return [
			String(story.number),
			story.title,
			story.labels.join(', '),
			iteration === null ? '' : String(iteration),
			iteration === null ? '' : day(iterationStartDate(project.calendar, iteration)),
			iteration === null ? '' : day(iterationEndDate(project.calendar, iteration)),
			story.type,
			story.points === null ? '' : String(story.points),
			story.priority ? 'p1 - High' : '',
			// Pivotal had no closed; ours says so plainly, and reads it back
			story.state,
			story.createdAt.toISOString(),
			story.acceptedAt?.toISOString() ?? '',
			story.deadline ?? '',
			story.requestedBy ?? '',
			story.description,
			storyLink(project.url, story.number),
			...story.owners,
			...Array.from({ length: ownerColumns - story.owners.length }, () => ''),
			...blockers.flat(),
			...Array.from({ length: 2 * (blockerColumns - blockers.length) }, () => ''),
			story.proofUrl ?? '',
			...(hasPivotalIds ? [story.pivotalId ?? ''] : []),
			...comments,
			...Array.from({ length: commentColumns - comments.length }, () => ''),
		]
	})
	return toCsv([header, ...rows])
}

/** "My project" becomes "My_project_20261217_0930.csv", the name the importer turns back into "My project". */
export function exportFileName(projectName: string, now: Date): string {
	const base = projectName.replace(/[^A-Za-z0-9-]+/g, '_').replace(/^_+|_+$/g, '') || 'project'
	const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 13).replace('T', '_')
	return `${base}_${stamp}.csv`
}

export async function loadExportStories(prisma: PrismaClient, projectId: string): Promise<ExportStory[]> {
	const [stories, members, blockers] = await Promise.all([
		prisma.story.findMany({
			where: { projectId },
			include: {
				labels: { include: { label: { select: { name: true } } } },
				comments: { select: { content: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
				owners: OWNERS_INCLUDE,
			},
		}),
		listMembers(prisma, projectId),
		projectBlockers(prisma, [projectId]),
	])
	// Like the JSON export, only people on the project now are named
	const emails = new Map(members.map(m => [m.userId, m.email]))
	return withBlockers(stories, blockers).map(s => ({
		...s,
		labels: s.labels.map(l => l.label.name),
		requestedBy: s.requestedById === null ? null : (emails.get(s.requestedById) ?? null),
		owners: s.owners.flatMap(o => (emails.has(o.user.id) ? [o.user.email] : [])),
	}))
}
