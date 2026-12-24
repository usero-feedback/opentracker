import { z } from 'zod'
import { RepositoryUrl } from '~/github/payload'
import { BLOCKED_REASON_MAX } from '../blocked'
import { deadlineArg } from '../deadline'
import { EPIC_DESCRIPTION_MAX } from '../epics'
import { DEFAULT_VELOCITY_WINDOW } from '../iterations'
import { pivotalIdArg } from '../pivotal-id'
import { MAX_OWNERS } from '../owners'
import { DEFAULT_POINT_SCALE, POINT_SCALE_NAMES, VELOCITY_WINDOWS } from '../project-settings'
import { proofUrlArg } from '../proof-url'
import { STORY_FIELDS } from '../story-fields'

// The full project export, documented in docs/export-format.md; bump the version on any breaking change
export const EXPORT_FORMAT = 'opentracker-export'
export const EXPORT_VERSION = 1
/** Lets the busiest single story still import in one Worker request; an export leaves out a story's oldest moves to stay under it. */
export const HISTORY_MAX = 6000

const DAY_MS = 24 * 60 * 60 * 1000

const iso = z.iso.datetime()
const id = z.string().min(1).max(100)
const labelName = z.string().trim().min(1).max(100)
const person = z.string().max(500)

export const STORY_TYPES = ['feature', 'bug', 'chore', 'release'] as const
export const STORY_STATES = [
	'unscheduled',
	'unstarted',
	'started',
	'finished',
	'delivered',
	'accepted',
	'rejected',
	'closed',
] as const
export const ACTOR_TYPES = ['person', 'agent', 'import', 'github'] as const

export const ExportHistorySchema = z.object({
	at: iso,
	actor: person,
	actorType: z.enum(ACTOR_TYPES),
	field: z.enum(STORY_FIELDS),
	from: z.string().max(200_000).nullable(),
	to: z.string().max(200_000).nullable(),
})

export const ExportCommentSchema = z.object({
	id,
	author: person.nullable(),
	// Whose push or pull request left it; missing from files made before that existed
	githubLogin: person.nullable().default(null),
	body: z.string().max(200_000),
	createdAt: iso,
})

export const ExportStorySchema = z.object({
	id,
	number: z.number().int().min(1).max(10_000_000),
	// Missing from a file made before stories kept it
	pivotalId: pivotalIdArg.nullable().default(null),
	type: z.enum(STORY_TYPES),
	title: z.string().min(1).max(5000),
	description: z.string().max(200_000),
	state: z.enum(STORY_STATES),
	points: z.number().int().min(0).max(100).nullable(),
	priority: z.boolean(),
	iteration: z.number().int().min(-1_000_000).max(1_000_000).nullable(),
	position: z.number().finite(),
	labels: z.array(labelName).max(100),
	// Older versions saved dates that don't exist; impossibleDeadline finds them, and the import leaves only the date out
	deadline: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date.')
		.nullable(),
	blockedReason: z.string().max(BLOCKED_REASON_MAX).nullable(),
	// Numbers of the stories it waits for; missing from a file made before that existed
	blockedBy: z.array(z.number().int().min(1).max(10_000_000)).max(100).default([]),
	proofUrl: proofUrlArg.nullable(),
	requester: person.nullable(),
	owners: z.array(person).max(MAX_OWNERS).default([]),
	startedBy: person.nullable(),
	createdAt: iso,
	updatedAt: iso,
	acceptedAt: iso.nullable(),
	// Missing from a file made before stories kept it
	finishedAt: iso.nullable().default(null),
	startedAt: iso.nullable(),
	// Caps that let the busiest single story still import in one Worker request
	comments: z.array(ExportCommentSchema).max(2000),
	history: z.array(ExportHistorySchema).max(HISTORY_MAX),
})

export const ExportLabelSchema = z.object({
	id,
	name: labelName,
	color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/),
})

export const ExportEpicSchema = z.object({
	id,
	// Names the epic; one from the labels list
	label: labelName,
	description: z.string().max(EPIC_DESCRIPTION_MAX).nullable(),
	createdAt: iso,
})

// Older than any tracker; an ancient start would mean thousands of iterations to report on
const EARLIEST_START = Date.UTC(2000, 0, 1)
const startDate = iso.refine(value => Date.parse(value) >= EARLIEST_START, 'Dates before 2000 are not supported')

const ExportScheduleSchema = z
	.array(z.object({ from: z.number().int().min(0), start: startDate, length: z.number().int().min(1).max(60) }))
	.min(1)
	.max(1000)
	.refine(segments => {
		const [first] = segments
		if (!first || first.from > 1) return false
		return segments.slice(1).every((segment, i) => {
			const before = segments[i]
			const leadsTo = Date.parse(before.start) + (segment.from - before.from) * before.length * DAY_MS
			return segment.from > before.from && Date.parse(segment.start) === leadsTo
		})
	}, 'The iteration schedule must start at iteration 1 (or 0) and each stretch must start where the one before ends')

export const ExportProjectSchema = z.object({
	id,
	name: z.string().trim().min(1).max(200),
	velocity: z.number().int().min(0).max(1000),
	velocityOverride: z.number().int().min(0).max(1000).nullable(),
	iterationLength: z.number().int().min(1).max(30),
	// Defaults below read a file made before projects had these settings
	iterationSchedule: ExportScheduleSchema.nullable().default(null),
	// For readers of the file; the calendar itself is createdAt and iterationSchedule
	startWeekday: z.number().int().min(0).max(6).optional(),
	pointScale: z.enum(POINT_SCALE_NAMES).default(DEFAULT_POINT_SCALE),
	estimateBugsAndChores: z.boolean().default(false),
	velocityWindow: z
		.number()
		.int()
		.refine(value => VELOCITY_WINDOWS.includes(value))
		.default(DEFAULT_VELOCITY_WINDOW),
	nextStoryNumber: z.number().int().min(1).max(10_000_001),
	isPublic: z.boolean(),
	// GitHub repositories whose links a public board hides from visitors
	privateRepos: z.array(RepositoryUrl.max(500)).max(5000).default([]),
	createdAt: startDate,
})

export const ProjectExportSchema = z
	.object({
		format: z.literal(EXPORT_FORMAT),
		version: z.literal(EXPORT_VERSION),
		exportedAt: iso,
		project: ExportProjectSchema,
		labels: z.array(ExportLabelSchema).max(5000),
		epics: z.array(ExportEpicSchema).max(5000).default([]),
		stories: z.array(ExportStorySchema).max(100_000),
	})
	.superRefine((file, ctx) => {
		const seen = new Set<number>()
		for (const story of file.stories) {
			if (seen.has(story.number)) ctx.addIssue({ code: 'custom', message: `Story number ${story.number} appears twice` })
			seen.add(story.number)
		}
	})

export type ProjectExport = z.infer<typeof ProjectExportSchema>
export type ExportProject = z.infer<typeof ExportProjectSchema>
export type ExportLabel = z.infer<typeof ExportLabelSchema>
export type ExportEpic = z.infer<typeof ExportEpicSchema>
export type ExportStory = z.infer<typeof ExportStorySchema>
export type ExportComment = z.infer<typeof ExportCommentSchema>
export type ExportHistory = z.infer<typeof ExportHistorySchema>
export type ActorType = (typeof ACTOR_TYPES)[number]

const Header = z.object({ format: z.literal(EXPORT_FORMAT), version: z.number() })

export class ExportFileError extends Error {}

/** Validates a parsed export file, with a readable reason when it can't be imported. */
export function readProjectExport(raw: unknown): ProjectExport {
	const header = Header.safeParse(raw)
	if (!header.success) throw new ExportFileError("This file isn't an opentracker export.")
	if (header.data.version > EXPORT_VERSION)
		throw new ExportFileError('This export is from a newer version of opentracker. Export it again from there.')
	const parsed = ProjectExportSchema.safeParse(raw)
	if (!parsed.success) {
		const issue = parsed.error.issues[0]
		const where = issue.path.length > 0 ? ` (${issue.path.map(String).join('.')})` : ''
		throw new ExportFileError(`This export can't be imported: ${issue.message}${where}.`)
	}
	return parsed.data
}

/** A release's deadline that is no real date, such as 2026-02-31, which an import leaves out; null when there is none. */
export function impossibleDeadline({ type, deadline }: Pick<ExportStory, 'type' | 'deadline'>): string | null {
	return type === 'release' && deadline !== null && !deadlineArg.safeParse(deadline).success ? deadline : null
}

/** The story number a new project starts handing out, so nothing filed during the import collides with an imported one. */
export function nextNumberAfter(file: Pick<ProjectExport, 'project' | 'stories'>): number {
	return file.stories.reduce((next, s) => Math.max(next, s.number + 1), file.project.nextStoryNumber)
}
