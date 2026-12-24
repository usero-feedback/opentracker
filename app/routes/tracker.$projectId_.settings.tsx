import { ArrowLeft, Check } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import type { ActionFunctionArgs, ClientActionFunctionArgs, LoaderFunctionArgs, MetaFunction } from 'react-router'
import { data, Form, isRouteErrorResponse, Link, redirect, useFetcher, useLoaderData } from 'react-router'
import { z } from 'zod'
import { RootErrorBoundary } from '~/components/GeneralErrorBoundary'
import { GitHubSection } from '~/components/GitHubSection'
import { WebhooksSection } from '~/components/WebhooksSection'
import { connectGitHub, disconnectGitHub, githubStatus, renewGitHubSecret } from '~/github/connection.server'
import { useLeaveGuard } from '~/hooks/use-leave-guard'
import { cn } from '~/lib/utils'
import { projectChanged, projectDeletedLater } from '~/live/notify.server'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { canManage } from '~/utils/board-access'
import { openBoard } from '~/utils/open-board.server'
import { deserialise, jsonToFormData } from '~/utils/deserialise'
import {
	currentLength,
	iterationNumberAt,
	iterationStartDate,
	replanCalendar,
	startWeekday,
	type IterationCalendar,
} from '~/utils/iterations'
import {
	CALENDAR_SELECT,
	editedSettings,
	followSaved,
	ITERATION_WEEKS,
	overtakenMessage,
	overtakenSettings,
	POINT_SCALE_LABEL,
	POINT_SCALE_NAMES,
	pointScaleOf,
	projectCalendar,
	ProjectSettingsSchema,
	scaleValues,
	VELOCITY_WINDOWS,
	type PointScale,
	type ProjectSettings,
	type SettingsEdit,
} from '~/utils/project-settings'
import { saveProjectSettings } from '~/utils/project-settings.server'
import { getLoginRedirectString } from '~/utils/session.server'
import { urlRules } from '~/webhooks/deliver.server'
import { deliveriesPaused } from '~/webhooks/usage.server'
import { addWebhook, deleteWebhook, enableWebhook, listWebhooks } from '~/webhooks/webhooks.server'

export const meta: MetaFunction<typeof loader> = ({ data }) => [
	{ title: `Settings · ${data?.project.name ?? 'Project'} · opentracker` },
	{ name: 'robots', content: 'noindex' },
]

// Owners only. A project they can't see looks missing; one they can see says why
async function requireOwner(request: Request, context: LoaderFunctionArgs['context'], projectId: string) {
	const { prisma, user, project, access } = await openBoard(request, context, projectId, prisma =>
		prisma.project.findUnique({
			where: { id: projectId },
			select: {
				id: true,
				name: true,
				isPublic: true,
				pointScale: true,
				estimateBugsAndChores: true,
				velocity: true,
				velocityWindow: true,
				...CALENDAR_SELECT,
			},
		}),
	)
	if (!user) throw redirect(getLoginRedirectString(request))
	// As on Members, a public board's visitors learn nothing about its team
	if (!project || access === 'public') throw new Response('Project not found', { status: 404 })
	if (!canManage(access)) throw new Response('Only owners can change settings', { status: 403 })
	return { prisma, project }
}

type SettingsRow = Awaited<ReturnType<typeof requireOwner>>['project']

function savedSettings(project: SettingsRow, now: Date): ProjectSettings {
	const calendar = projectCalendar(project)
	return {
		name: project.name,
		iterationLength: currentLength(calendar),
		startWeekday: startWeekday(calendar, now),
		pointScale: pointScaleOf(project.pointScale),
		initialVelocity: project.velocity,
		velocityWindow: project.velocityWindow,
		estimateBugsAndChores: project.estimateBugsAndChores,
	}
}

export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const { prisma, project } = await requireOwner(request, context, params.projectId ?? '')
	const now = new Date()
	const [storyCount, webhooks, webhooksPaused, github] = await Promise.all([
		prisma.story.count({ where: { projectId: project.id } }),
		listWebhooks(prisma, project.id),
		deliveriesPaused(prisma, project.id, now),
		githubStatus(prisma, project.id, now),
	])
	return {
		now,
		storyCount,
		webhooks,
		webhooksPaused,
		github,
		githubPayloadUrl: `${new URL(request.url).origin}/api/github/${project.id}`,
		calendar: projectCalendar(project),
		project: { id: project.id, name: project.name },
		settings: savedSettings(project, now),
	}
}

const SettingsAction = z.discriminatedUnion('type', [
	// Just the settings the owner changed, and what each was when they began
	ProjectSettingsSchema.partial().extend({ type: z.literal('save'), base: z.record(z.string(), z.unknown()) }),
	z.object({ type: z.literal('delete'), confirmName: z.string() }),
	z.object({ type: z.literal('addWebhook'), url: z.string().trim() }),
	z.object({ type: z.literal('deleteWebhook'), id: z.string() }),
	z.object({ type: z.literal('enableWebhook'), id: z.string() }),
	z.object({ type: z.literal('connectGitHub') }),
	z.object({ type: z.literal('renewGitHubSecret') }),
	z.object({ type: z.literal('disconnectGitHub') }),
])

export type SettingsActionData =
	| { type: 'saved' }
	/** Someone else got there first; `now` is what they made it */
	| { type: 'overtaken'; error: string; now: Partial<ProjectSettings> }
	| { type: 'webhookAdded'; url: string; secret: string }
	| { type: 'githubSecret'; secret: string }
	| { type: 'error'; error: string }

export const action = async ({ params, request, context }: ActionFunctionArgs) => {
	const { prisma, project } = await requireOwner(request, context, params.projectId ?? '')
	let input: z.infer<typeof SettingsAction>
	try {
		input = await deserialise(request, SettingsAction)
	} catch (error) {
		const issue = error instanceof z.ZodError ? error.issues[0]?.message : undefined
		return data<SettingsActionData>({ type: 'error', error: issue ?? 'Check the settings and try again.' }, { status: 400 })
	}

	if (input.type === 'delete') {
		if (input.confirmName.trim() !== project.name.trim()) {
			return data<SettingsActionData>({ type: 'error', error: "That isn't the project's name." }, { status: 400 })
		}
		await prisma.project.delete({ where: { id: project.id } })
		projectDeletedLater(context, project.id)
		return redirect('/tracker?list')
	}
	if (input.type === 'addWebhook') {
		const added = await addWebhook(prisma, project.id, input.url, urlRules(request, context))
		if (!added.ok) return data<SettingsActionData>({ type: 'error', error: added.error }, { status: 400 })
		return data<SettingsActionData>({ type: 'webhookAdded', url: added.url, secret: added.secret })
	}
	if (input.type === 'deleteWebhook' || input.type === 'enableWebhook') {
		await (input.type === 'deleteWebhook' ? deleteWebhook : enableWebhook)(prisma, project.id, input.id)
		return data<SettingsActionData>({ type: 'saved' })
	}
	if (input.type === 'connectGitHub' || input.type === 'renewGitHubSecret') {
		const makeSecret = input.type === 'connectGitHub' ? connectGitHub : renewGitHubSecret
		const secret = await makeSecret(prisma, project.id, contextToBackendConfig(context).sessionSecret)
		if (secret !== null) return data<SettingsActionData>({ type: 'githubSecret', secret })
		const error = input.type === 'connectGitHub' ? 'This is already on.' : 'This is off.'
		return data<SettingsActionData>({ type: 'error', error }, { status: 409 })
	}
	if (input.type === 'disconnectGitHub') {
		await disconnectGitHub(prisma, project.id)
		return data<SettingsActionData>({ type: 'saved' })
	}

	const { type: _type, base, ...settings } = input
	const overtaken = overtakenSettings(settings, base, savedSettings(project, new Date()))
	if (Object.keys(overtaken).length > 0) {
		// Not an error status, so the page reloads and shows what they changed
		return data<SettingsActionData>({ type: 'overtaken', error: overtakenMessage(overtaken), now: overtaken })
	}
	// Open boards reload and re-plan
	projectChanged(prisma, project.id, 'everything')
	const saved = await saveProjectSettings(prisma, project.id, settings)
	if (!saved.ok) return data<SettingsActionData>({ type: 'error', error: saved.error }, { status: 400 })
	return data<SettingsActionData>({ type: 'saved' })
}

// A failed request keeps the page and what was typed, instead of showing the error page
export const clientAction = async ({ request, serverAction }: ClientActionFunctionArgs) => {
	try {
		return await serverAction<typeof action>()
	} catch (error) {
		if (error instanceof Response || request.signal.aborted) throw error
		// Trying again can't help someone who is no longer an owner
		const refusal = isRouteErrorResponse(error) && error.status < 500 && typeof error.data === 'string' ? error.data : null
		if (refusal !== null) return data<SettingsActionData>({ type: 'error', error: `Not saved. ${refusal}.` }, { status: 403 })
		return data<SettingsActionData>({ type: 'error', error: 'Not saved. Try again.' }, { status: 503 })
	}
}

const WEEKDAYS = [
	{ value: 1, label: 'Monday' },
	{ value: 2, label: 'Tuesday' },
	{ value: 3, label: 'Wednesday' },
	{ value: 4, label: 'Thursday' },
	{ value: 5, label: 'Friday' },
	{ value: 6, label: 'Saturday' },
	{ value: 0, label: 'Sunday' },
] as const

const field =
	'h-10 rounded-md border border-field bg-slate-900 px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500/40'
const primaryButton =
	'inline-flex h-10 shrink-0 items-center justify-center rounded-md bg-slate-100 px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-slate-100'

const day = (date: Date) => date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/** A label column beside its controls from sm up, stacked on phones. */
function Row({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
	const Label = htmlFor ? 'label' : 'p'
	return (
		<div className='grid gap-3 py-6 sm:grid-cols-[9rem_1fr] sm:gap-6'>
			<Label htmlFor={htmlFor} className='pt-2 text-sm text-slate-300'>
				{label}
			</Label>
			<div className='min-w-0'>{children}</div>
		</div>
	)
}

/** Radio buttons drawn as one segmented control; arrow keys move between them like any radio group. */
function Segmented<T extends string | number>({
	legend,
	name,
	options,
	value,
	onChange,
}: {
	legend: string
	name: string
	options: ReadonlyArray<{ value: T; label: string }>
	value: T
	onChange: (value: T) => void
}) {
	return (
		<fieldset>
			<legend className='sr-only'>{legend}</legend>
			<div className='inline-flex rounded-md border border-slate-700 bg-slate-900 p-0.5'>
				{options.map(option => {
					const checked = option.value === value
					return (
						<label
							key={option.value}
							className={cn(
								'inline-flex h-8 cursor-pointer items-center rounded px-3 text-xs tabular-nums transition-colors',
								'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-slate-400',
								checked ? 'bg-slate-100 font-medium text-slate-900' : 'text-slate-400 hover:text-slate-100',
							)}
						>
							<input
								type='radio'
								name={name}
								value={String(option.value)}
								checked={checked}
								onChange={() => onChange(option.value)}
								className='sr-only'
							/>
							{option.label}
						</label>
					)
				})}
			</div>
		</fieldset>
	)
}

type Cell = { iteration: number; start: Date; current: boolean; past: boolean; moved: boolean }

// Two iterations back, the current one and three ahead, as planned with the settings on screen
function ribbonCells(saved: IterationCalendar, planned: IterationCalendar, now: Date): Cell[] {
	const current = iterationNumberAt(planned, now)
	const first = Math.max(1, current - 2)
	return Array.from({ length: current + 3 - first + 1 }, (_, i) => {
		const iteration = first + i
		const start = iterationStartDate(planned, iteration)
		return {
			iteration,
			start,
			current: iteration === current,
			past: iteration < current,
			moved: start.getTime() !== iterationStartDate(saved, iteration).getTime(),
		}
	})
}

/** The iteration calendar as it will be: earlier iterations hold still, the rest follow the new length and weekday. */
function IterationRibbon({ cells }: { cells: Cell[] }) {
	return (
		<ol
			className='mt-5 grid gap-1'
			style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}
			aria-label='Iteration start dates'
		>
			{cells.map(cell => (
				<li key={cell.iteration} className='min-w-0'>
					<span
						aria-hidden
						className={cn(
							'block h-1.5 rounded-full transition-colors duration-300',
							cell.past && 'bg-slate-800',
							cell.current && 'bg-blue-400',
							!cell.past && !cell.current && (cell.moved ? 'bg-slate-200' : 'bg-slate-600'),
						)}
					/>
					<span
						// Remounts when the date moves, so the change fades in
						key={cell.start.toISOString()}
						className={cn(
							'mt-2 block truncate text-[11px] tabular-nums',
							cell.past ? 'text-slate-500' : cell.current ? 'text-blue-300' : 'text-slate-400',
							cell.moved && 'text-slate-100 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300',
						)}
					>
						{day(cell.start)}
						{cell.current && <span className='sr-only'> (current)</span>}
					</span>
				</li>
			))}
		</ol>
	)
}

function ScaleChips({ values }: { values: readonly number[] }) {
	return (
		<span className='flex gap-0.5' aria-hidden>
			{values.map(value => (
				<span
					key={value}
					className='flex h-6 w-6 items-center justify-center rounded bg-slate-800 text-[11px] font-semibold tabular-nums text-slate-300'
				>
					{value}
				</span>
			))}
		</span>
	)
}

function SettingsForm({ saved, calendar, now }: { saved: ProjectSettings; calendar: IterationCalendar; now: Date }) {
	const fetcher = useFetcher<SettingsActionData>()
	const [edit, setEdit] = useState<SettingsEdit>({ settings: saved, base: saved })
	const { settings, base } = edit
	const set = <K extends keyof ProjectSettings>(key: K, value: ProjectSettings[K]) =>
		setEdit(current => ({ ...current, settings: { ...current.settings, [key]: value } }))
	const ids = useId()

	// `before` is the last answer when it was sent, so only a new one counts
	const [sending, setSending] = useState<{ changes: Partial<ProjectSettings>; before: unknown } | null>(null)
	const saving = sending !== null
	const answer = fetcher.data
	useLayoutEffect(() => {
		if (fetcher.state !== 'idle' || (sending !== null && sending.before === answer)) return
		let landed: Partial<ProjectSettings> = {}
		if (sending !== null && answer?.type === 'saved') landed = sending.changes
		if (sending !== null && answer?.type === 'overtaken') landed = answer.now
		setSending(null)
		// What was typed during the save stays an edit, of what was just saved
		setEdit(current => followSaved({ ...current, base: { ...current.base, ...landed } }, saved))
	}, [fetcher.state, answer, sending, saved])

	const changes = editedSettings(edit)
	const dirty = Object.keys(changes).length > 0
	useLeaveGuard(dirty, saving)
	const justSaved = !dirty && !saving && answer?.type === 'saved'
	const error = !saving && answer && 'error' in answer ? answer.error : null

	const replans = settings.iterationLength !== saved.iterationLength || settings.startWeekday !== saved.startWeekday
	const planned = useMemo(
		() => (replans ? replanCalendar(calendar, now, settings.iterationLength, settings.startWeekday) : calendar),
		[replans, calendar, now, settings.iterationLength, settings.startWeekday],
	)
	const cells = ribbonCells(calendar, planned, now)

	const lengths = ITERATION_WEEKS.map(weeks => ({ value: weeks * 7, label: `${weeks}w` }))
	// A project made with a length in days keeps it on offer until it switches to weeks
	if (!lengths.some(option => option.value === saved.iterationLength))
		lengths.push({ value: saved.iterationLength, label: `${saved.iterationLength}d` })

	const submit = (event: React.FormEvent) => {
		event.preventDefault()
		if (!dirty || saving) return
		if (changes.name !== undefined) set('name', changes.name)
		setSending({ changes, before: answer })
		fetcher.submit(jsonToFormData({ type: 'save', ...changes, base }), { method: 'POST' })
	}

	return (
		// Form, not form: the router then knows this route before the first save, which offline would show the error page
		<Form method='post' onSubmit={submit} className='mt-6 divide-y divide-slate-800/80 border-y border-slate-800/80'>
			<Row label='Name' htmlFor={`${ids}-name`}>
				<input
					id={`${ids}-name`}
					required
					maxLength={200}
					value={settings.name}
					onChange={e => set('name', e.target.value)}
					autoComplete='off'
					className={cn(field, 'w-full')}
				/>
			</Row>

			<Row label='Iterations'>
				<div className='flex flex-wrap items-center gap-x-4 gap-y-3'>
					<Segmented
						legend='Iteration length'
						name='iterationLength'
						options={lengths}
						value={settings.iterationLength}
						onChange={value => set('iterationLength', value)}
					/>
					<label className='flex items-center gap-3 text-sm text-slate-400'>
						starting
						<select
							value={settings.startWeekday}
							onChange={e => set('startWeekday', Number(e.target.value))}
							className={cn(field, 'h-9 pr-8')}
							aria-label='Start day'
						>
							{WEEKDAYS.map(weekday => (
								<option key={weekday.value} value={weekday.value}>
									{weekday.label}
								</option>
							))}
						</select>
					</label>
				</div>
				<IterationRibbon cells={cells} />
			</Row>

			<Row label='Points'>
				<fieldset>
					<legend className='sr-only'>Point scale</legend>
					<div className='flex flex-col gap-1'>
						{POINT_SCALE_NAMES.map(scale => (
							<ScaleOption
								key={scale}
								scale={scale}
								checked={settings.pointScale === scale}
								onSelect={() => set('pointScale', scale)}
							/>
						))}
					</div>
				</fieldset>
				<label className='mt-4 flex w-fit cursor-pointer items-center gap-3 px-3 text-sm text-slate-300'>
					<span className='relative flex h-4 w-4 shrink-0'>
						<input
							type='checkbox'
							checked={settings.estimateBugsAndChores}
							onChange={e => set('estimateBugsAndChores', e.target.checked)}
							className='peer h-4 w-4 cursor-pointer appearance-none rounded-sm border border-field bg-slate-900 checked:border-slate-100 checked:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400'
						/>
						<Check
							aria-hidden
							strokeWidth={3}
							className='pointer-events-none absolute inset-0 m-auto hidden h-3 w-3 text-slate-900 peer-checked:block'
						/>
					</span>
					Bugs and chores get points
				</label>
			</Row>

			<Row label='Velocity'>
				<div className='flex flex-col gap-4'>
					<label htmlFor={`${ids}-velocity`} className='flex items-center gap-3 text-sm text-slate-400'>
						<input
							id={`${ids}-velocity`}
							type='number'
							inputMode='numeric'
							required
							min={1}
							max={100}
							value={Number.isNaN(settings.initialVelocity) ? '' : settings.initialVelocity}
							onChange={e => set('initialVelocity', e.target.valueAsNumber)}
							className={cn(field, 'h-9 w-20 tabular-nums')}
						/>
						points to start with
					</label>
					<div className='flex flex-wrap items-center gap-3 text-sm text-slate-400'>
						<span>Average over</span>
						<Segmented
							legend='Iterations velocity averages'
							name='velocityWindow'
							options={VELOCITY_WINDOWS.map(n => ({ value: n, label: String(n) }))}
							value={settings.velocityWindow}
							onChange={value => set('velocityWindow', value)}
						/>
						<span>{settings.velocityWindow === 1 ? 'iteration' : 'iterations'}</span>
					</div>
				</div>
			</Row>

			<div className='flex items-center justify-end gap-4 py-6'>
				{error && (
					<p role='alert' className='mr-auto text-xs text-rose-300'>
						{error}
					</p>
				)}
				<p aria-live='polite' className='text-xs text-emerald-300'>
					{justSaved && (
						<span className='inline-flex items-center gap-1.5 motion-safe:animate-in motion-safe:fade-in'>
							<Check className='h-3.5 w-3.5' />
							Saved
						</span>
					)}
				</p>
				<button type='submit' disabled={!dirty || saving} className={primaryButton}>
					{saving ? 'Saving...' : 'Save changes'}
				</button>
			</div>
		</Form>
	)
}

function ScaleOption({ scale, checked, onSelect }: { scale: PointScale; checked: boolean; onSelect: () => void }) {
	return (
		<label
			className={cn(
				'flex cursor-pointer items-center gap-4 rounded-md border px-3 py-2 transition-colors',
				'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-slate-400',
				checked ? 'border-slate-500 bg-slate-900' : 'border-transparent hover:bg-slate-900/60',
			)}
		>
			<input type='radio' name='pointScale' value={scale} checked={checked} onChange={onSelect} className='sr-only' />
			<span
				aria-hidden
				className={cn(
					'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border',
					checked ? 'border-slate-100' : 'border-field',
				)}
			>
				{checked && <span className='h-1.5 w-1.5 rounded-full bg-slate-100' />}
			</span>
			<ScaleChips values={scaleValues(scale)} />
			<span className={cn('ml-auto text-xs', checked ? 'text-slate-200' : 'text-slate-500')}>{POINT_SCALE_LABEL[scale]}</span>
		</label>
	)
}

function DeleteProject({ name, storyCount }: { name: string; storyCount: number }) {
	const fetcher = useFetcher<SettingsActionData>({ key: 'delete' })
	const [typed, setTyped] = useState('')
	const id = useId()
	const matches = typed.trim() === name.trim()
	const deleting = fetcher.state !== 'idle'
	const error = !deleting && fetcher.data?.type === 'error' ? fetcher.data.error : null

	const submit = (event: React.FormEvent) => {
		event.preventDefault()
		if (!matches) return
		fetcher.submit(jsonToFormData({ type: 'delete', confirmName: typed }), { method: 'POST' })
	}

	return (
		<section aria-labelledby={`${id}-heading`} className='mt-16'>
			<h2 id={`${id}-heading`} className='text-sm font-medium text-rose-300'>
				Delete project
			</h2>
			<form onSubmit={submit} className='mt-3 rounded-lg border border-rose-500/25 p-4'>
				<label htmlFor={`${id}-confirm`} className='block text-xs leading-relaxed text-slate-400'>
					Type <span className='text-slate-200'>{name}</span> to delete it
					{storyCount > 0 && ` and its ${storyCount} ${storyCount === 1 ? 'story' : 'stories'}`} for everyone.
				</label>
				<div className='mt-3 flex flex-col gap-2 sm:flex-row'>
					<input
						id={`${id}-confirm`}
						value={typed}
						onChange={e => setTyped(e.target.value)}
						autoComplete='off'
						spellCheck={false}
						className={cn(field, 'w-full min-w-0 sm:flex-1 focus:border-rose-400/70')}
					/>
					<button
						type='submit'
						disabled={!matches || deleting}
						className='h-10 rounded-md bg-rose-500/90 px-4 text-sm font-medium text-white transition-colors hover:bg-rose-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:cursor-not-allowed disabled:bg-rose-500/20 disabled:text-rose-200/50'
					>
						{deleting ? 'Deleting...' : 'Delete project'}
					</button>
				</div>
				{error && (
					<p role='alert' className='mt-2 text-xs text-rose-300'>
						{error}
					</p>
				)}
			</form>
		</section>
	)
}

export default function Settings() {
	const { project, settings, calendar, now, storyCount, webhooks, webhooksPaused, github, githubPayloadUrl } =
		useLoaderData<typeof loader>()

	return (
		<div className="min-h-screen bg-slate-950 text-slate-200 font-['JetBrains_Mono',_'SF_Mono',_'Fira_Code',_monospace]">
			<main className='mx-auto max-w-2xl px-4 pb-24 pt-6 sm:px-6 sm:pt-10'>
				<Link
					to={`/tracker/${project.id}`}
					className='inline-flex max-w-full items-center gap-2 rounded-md py-1 pr-2 text-sm text-slate-400 transition-colors hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500'
				>
					<ArrowLeft className='h-4 w-4 shrink-0' />
					<span className='truncate'>{project.name}</span>
				</Link>
				<h1 className='mt-6 text-2xl font-semibold tracking-tight text-slate-50'>Settings</h1>

				<SettingsForm saved={settings} calendar={calendar} now={now} />

				<GitHubSection status={github} payloadUrl={githubPayloadUrl} now={now} />

				<WebhooksSection webhooks={webhooks} paused={webhooksPaused} now={now} />

				<DeleteProject name={project.name} storyCount={storyCount} />
			</main>
		</div>
	)
}

export const ErrorBoundary = RootErrorBoundary
