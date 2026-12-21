import { z } from 'zod'
import { fixedCalendar, type IterationCalendar } from './iterations'
import type { StoryType } from './tracker-db.server'

export const POINT_SCALES = {
	linear: [0, 1, 2, 3],
	powers: [0, 1, 2, 4, 8],
	fibonacci: [0, 1, 2, 3, 5, 8],
} as const satisfies Record<string, readonly number[]>

export type PointScale = keyof typeof POINT_SCALES
export const POINT_SCALE_NAMES = ['linear', 'powers', 'fibonacci'] as const satisfies readonly PointScale[]
export const DEFAULT_POINT_SCALE: PointScale = 'powers'

export const POINT_SCALE_LABEL: Record<PointScale, string> = {
	linear: 'Linear',
	powers: 'Powers of 2',
	fibonacci: 'Fibonacci',
}

export function isPointScale(value: unknown): value is PointScale {
	return typeof value === 'string' && (POINT_SCALE_NAMES as readonly string[]).includes(value)
}

/** An unknown stored value reads as the default scale. */
export function pointScaleOf(value: string): PointScale {
	return isPointScale(value) ? value : DEFAULT_POINT_SCALE
}

export function scaleValues(scale: PointScale): readonly number[] {
	return POINT_SCALES[scale]
}

export function isOnScale(points: number, scale: PointScale): boolean {
	return scaleValues(scale).includes(points)
}

/** Every value some scale allows, for schemas that check the project's own scale afterwards. */
export const ANY_SCALE_POINTS: readonly number[] = [...new Set<number>(Object.values(POINT_SCALES).flat())].sort((a, b) => a - b)

/** What a project's estimates follow. */
export interface EstimateRules {
	pointScale: PointScale
	estimateBugsAndChores: boolean
}

const STORY_TYPES: readonly StoryType[] = ['feature', 'bug', 'chore', 'release']
export function isStoryType(value: unknown): value is StoryType {
	return typeof value === 'string' && (STORY_TYPES as readonly string[]).includes(value)
}

export function isEstimable(type: StoryType, rules: Pick<EstimateRules, 'estimateBugsAndChores'>): boolean {
	if (type === 'release') return false
	return type === 'feature' || rules.estimateBugsAndChores
}

/** Why these points can't go on this story, or null when they can. */
export function pointsRefusal(points: number, type: StoryType, rules: EstimateRules): string | null {
	if (type === 'release') return 'Releases cannot have points.'
	if (!isEstimable(type, rules))
		return `This project doesn't estimate ${type}s. A project owner can turn on points for bugs and chores in settings.`
	if (!isOnScale(points, rules.pointScale))
		return `Points must be one of ${scaleValues(rules.pointScale).join(', ')} (this project's ${POINT_SCALE_LABEL[rules.pointScale].toLowerCase()} scale).`
	return null
}

/** Points that count toward velocity and planning: bugs and chores count only when the project estimates them. */
export function countedPoints(
	story: { type: string; points: number | null },
	rules: Pick<EstimateRules, 'estimateBugsAndChores'>,
): number | null {
	if (story.type === 'feature') return story.points
	if ((story.type === 'bug' || story.type === 'chore') && rules.estimateBugsAndChores) return story.points
	return null
}

export const VELOCITY_WINDOWS: readonly number[] = [1, 2, 3, 4]
export const ITERATION_WEEKS: readonly number[] = [1, 2, 3, 4]

export const ProjectSettingsSchema = z.object({
	name: z.string().trim().min(1, 'Give the project a name.').max(200),
	// Whole weeks, or the project's current length in days when it was made with another one
	iterationLength: z.number().int().min(1).max(30),
	startWeekday: z.number().int().min(0).max(6),
	pointScale: z.enum(POINT_SCALE_NAMES),
	initialVelocity: z
		.number()
		.int()
		.min(1, 'Start velocity at 1 point or more.')
		.max(100, 'Start velocity at 100 points or fewer.'),
	velocityWindow: z
		.number()
		.int()
		.refine(value => VELOCITY_WINDOWS.includes(value)),
	estimateBugsAndChores: z.boolean(),
})
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>
export const SETTING_KEYS = Object.keys(ProjectSettingsSchema.shape).filter(isSettingKey)

function isSettingKey(key: string): key is keyof ProjectSettings {
	return key in ProjectSettingsSchema.shape
}

/** Only what was edited, so a page left open can't put back a setting someone else has changed since. */
export function changedSettings(initial: ProjectSettings, edited: ProjectSettings): Partial<ProjectSettings> {
	const changed: Partial<ProjectSettings> = {}
	const pick = <K extends keyof ProjectSettings>(key: K) => {
		if (initial[key] !== edited[key]) changed[key] = edited[key]
	}
	for (const key of SETTING_KEYS) pick(key)
	return changed
}

/** Settings being edited; `base` is what each one was when its edit began. */
export interface SettingsEdit {
	settings: ProjectSettings
	base: ProjectSettings
}

/** Settings nobody edited follow what is saved now; edited ones stay as typed. */
export function followSaved({ settings, base }: SettingsEdit, saved: ProjectSettings): SettingsEdit {
	const next = { settings: { ...settings }, base: { ...base } }
	const follow = <K extends keyof ProjectSettings>(key: K) => {
		if (settings[key] !== base[key]) return
		next.settings[key] = saved[key]
		next.base[key] = saved[key]
	}
	for (const key of SETTING_KEYS) follow(key)
	return next
}

/** What to save: the edited settings, the name without stray spaces unless they were there already. */
export function editedSettings({ settings, base }: SettingsEdit): Partial<ProjectSettings> {
	const name = settings.name === base.name ? base.name : settings.name.trim()
	return changedSettings(base, { ...settings, name })
}

/** The settings in `edited` that someone else changed since the edit began, as they are now. */
export function overtakenSettings(
	edited: Partial<ProjectSettings>,
	base: Readonly<Record<string, unknown>>,
	now: ProjectSettings,
): Partial<ProjectSettings> {
	const overtaken: Partial<ProjectSettings> = {}
	const pick = <K extends keyof ProjectSettings>(key: K) => {
		if (key in edited && key in base && now[key] !== base[key] && now[key] !== edited[key]) overtaken[key] = now[key]
	}
	for (const key of SETTING_KEYS) pick(key)
	return overtaken
}

// 4 January 2026 was a Sunday
const weekdayName = (weekday: number) =>
	new Date(Date.UTC(2026, 0, 4 + weekday)).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** Each setting and what it is now, to read after "changed". */
const SETTING_CHANGE: { [K in keyof ProjectSettings]: (value: ProjectSettings[K]) => string } = {
	name: name => `the name to "${name}"`,
	iterationLength: days => `the iteration length to ${days % 7 === 0 ? plural(days / 7, 'week') : plural(days, 'day')}`,
	startWeekday: weekday => `the start day to ${weekdayName(weekday)}`,
	pointScale: scale => `the point scale to ${POINT_SCALE_LABEL[scale]}`,
	initialVelocity: points => `the starting velocity to ${points}`,
	velocityWindow: iterations => `the velocity average to ${plural(iterations, 'iteration')}`,
	estimateBugsAndChores: on => `points for bugs and chores to ${on ? 'on' : 'off'}`,
}

export function overtakenMessage(overtaken: Partial<ProjectSettings>): string {
	const change = <K extends keyof ProjectSettings>(key: K) => {
		const value = overtaken[key]
		return value === undefined ? [] : [SETTING_CHANGE[key](value)]
	}
	const changes = SETTING_KEYS.flatMap(key => change(key))
	return `Someone else changed ${new Intl.ListFormat('en-GB').format(changes)}. Save again to use yours.`
}

const ScheduleSchema = z
	.array(z.object({ from: z.number().int(), start: z.iso.datetime(), length: z.number().int().min(1).max(60) }))
	.min(1)

/** The project's iteration calendar: its saved schedule, or one length from its creation day. */
export function projectCalendar(project: {
	createdAt: Date
	iterationLength: number
	iterationSchedule: string | null
}): IterationCalendar {
	if (project.iterationSchedule === null) return fixedCalendar(project.createdAt, project.iterationLength)
	let raw: unknown
	try {
		raw = JSON.parse(project.iterationSchedule)
	} catch {
		return fixedCalendar(project.createdAt, project.iterationLength)
	}
	const parsed = ScheduleSchema.safeParse(raw)
	if (!parsed.success) return fixedCalendar(project.createdAt, project.iterationLength)
	return parsed.data.map(segment => ({ from: segment.from, start: new Date(segment.start), length: segment.length }))
}

export function serializeSchedule(calendar: IterationCalendar): string | null {
	if (calendar.length === 1) return null
	return JSON.stringify(
		calendar.map(segment => ({ from: segment.from, start: segment.start.toISOString(), length: segment.length })),
	)
}

/** Select for everything projectCalendar needs. */
export const CALENDAR_SELECT = { createdAt: true, iterationLength: true, iterationSchedule: true } as const
