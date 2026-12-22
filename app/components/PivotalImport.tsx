import { FileText, Upload, X } from 'lucide-react'
import { useState, type DragEvent } from 'react'
import { z } from 'zod'
import { importResultKey } from '~/components/ImportResultBanner'
import { cn } from '~/lib/utils'
import { jsonToFormData } from '~/utils/deserialise'
import { chunkExportStories, chunkStories, MAX_BLOCKERS_PER_REQUEST, splitEvery } from '~/utils/pivotal-import/chunks'
import { scaleValues, type PointScale } from '~/utils/project-settings'
import {
	buildImportPlan,
	type ImportPlan,
	type ImportSummary,
	linkToImported,
	projectNameFromFileName,
} from '~/utils/pivotal-import/mapping'
import { parsePivotalCsv, PivotalImportError } from '~/utils/pivotal-import/pivotal'
import {
	ExportFileError,
	impossibleDeadline,
	nextNumberAfter,
	type ProjectExport,
	readProjectExport,
} from '~/utils/project-export/format'
import { storyLink } from '~/utils/story-link'

const MAX_FILE_BYTES = 50 * 1024 * 1024
// A full export carries every story's history, so it runs larger than a Pivotal CSV
const MAX_EXPORT_BYTES = 250 * 1024 * 1024
const IMPORT_URL = '/tracker/import'

export type ImportSource = { kind: 'pivotal'; plan: ImportPlan } | { kind: 'export'; data: ProjectExport }

export type PivotalFile =
	| { status: 'ready'; name: string; source: ImportSource; summary: ImportSummary; projectName: string }
	| { status: 'invalid'; name: string; error: string }

export type ImportProgress = { done: number; total: number } | null

const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

export function summaryLine(summary: ImportSummary): string {
	const parts = [count(summary.stories, 'story', 'stories')]
	if (summary.epics > 0) parts.push(count(summary.epics, 'epic', 'epics'))
	parts.push(count(summary.labels, 'label', 'labels'), count(summary.comments, 'comment', 'comments'))
	return parts.join(', ')
}

/** The one line shown on the board after an import. */
export function resultLine(summary: ImportSummary, pointScale: PointScale): string {
	const changed = summary.estimatesAdjusted
	const scale = scaleValues(pointScale).join(', ')
	const estimates = changed > 0 ? ` ${count(changed, 'estimate', 'estimates')} rounded up to fit ${scale}.` : ''
	const dropped = summary.deadlinesDropped
	const why = dropped === 1 ? 'not a real date' : 'not real dates'
	const deadlines = dropped > 0 ? ` ${count(dropped, 'deadline', 'deadlines')} left out, ${why}.` : ''
	return `Imported ${summaryLine(summary)}.${estimates}${deadlines}`
}

function exportSummary(data: ProjectExport): ImportSummary {
	const comments = data.stories.reduce((n, s) => n + s.comments.length, 0)
	return {
		stories: data.stories.length,
		labels: data.labels.length,
		comments,
		estimatesAdjusted: 0,
		deadlinesDropped: data.stories.filter(s => impossibleDeadline(s) !== null).length,
		epics: data.epics.length,
		links: 0,
	}
}

async function readExportFile(file: File): Promise<PivotalFile> {
	if (file.size > MAX_EXPORT_BYTES) return { status: 'invalid', name: file.name, error: 'This file is over 250 MB.' }
	try {
		const raw: unknown = JSON.parse(await file.text())
		const data = readProjectExport(raw)
		const source = { kind: 'export' as const, data }
		return { status: 'ready', name: file.name, source, summary: exportSummary(data), projectName: data.project.name }
	} catch (error) {
		const message = error instanceof ExportFileError ? error.message : "This file isn't an opentracker export."
		return { status: 'invalid', name: file.name, error: message }
	}
}

export async function readPivotalFile(file: File, memberEmails: readonly string[] = []): Promise<PivotalFile> {
	if (/\.json$/i.test(file.name) || file.type === 'application/json') return readExportFile(file)
	if (file.size > MAX_FILE_BYTES) return { status: 'invalid', name: file.name, error: 'This file is over 50 MB.' }
	try {
		const plan = buildImportPlan(parsePivotalCsv(await file.text()), new Date(), memberEmails)
		const projectName = projectNameFromFileName(file.name)
		return { status: 'ready', name: file.name, source: { kind: 'pivotal', plan }, summary: plan.summary, projectName }
	} catch (error) {
		if (error instanceof PivotalImportError) return { status: 'invalid', name: file.name, error: error.message }
		return { status: 'invalid', name: file.name, error: "This file couldn't be read as a Pivotal Tracker CSV export." }
	}
}

const ErrorResponse = z.object({ error: z.string() })
const StartResponse = z.object({ projectId: z.string(), importToken: z.string() })

async function post(body: Record<string, unknown>): Promise<unknown> {
	const response = await fetch(IMPORT_URL, { method: 'POST', body: jsonToFormData(body) })
	const json: unknown = await response.json().catch(() => null)
	if (!response.ok) {
		const parsed = ErrorResponse.safeParse(json)
		throw new Error(parsed.success ? parsed.data.error : 'Saving the import failed. Try again.')
	}
	return json
}

export interface ImportOptions {
	/** Point links to Pivotal stories that are in the file at the imported ones */
	rewriteLinks: boolean
}

/** Creates the project, then sends stories in D1-sized chunks; a failed chunk deletes the half-made project. */
export function runImport(
	name: string,
	source: ImportSource,
	options: ImportOptions,
	onProgress: (done: number) => void,
): Promise<string> {
	return source.kind === 'pivotal'
		? runPivotalImport(name, source.plan, options, onProgress)
		: runExportImport(name, source.data, onProgress)
}

/** The links between stories, once every story is in. */
async function sendBlockers(
	target: { projectId: string; importToken: string },
	stories: ReadonlyArray<{ number: number; blockedBy: readonly number[] }>,
): Promise<void> {
	const blockers = stories.flatMap(s => s.blockedBy.map(blockedBy => ({ story: s.number, blockedBy })))
	for (const chunk of splitEvery(blockers, MAX_BLOCKERS_PER_REQUEST)) await post({ type: 'blockers', ...target, blockers: chunk })
}

export async function runExportImport(name: string, data: ProjectExport, onProgress: (done: number) => void): Promise<string> {
	const { project } = data
	const { projectId, importToken } = StartResponse.parse(
		await post({
			type: 'startExport',
			name,
			project: {
				velocity: project.velocity,
				velocityOverride: project.velocityOverride,
				velocityWindow: project.velocityWindow,
				iterationLength: project.iterationLength,
				iterationSchedule: project.iterationSchedule,
				pointScale: project.pointScale,
				estimateBugsAndChores: project.estimateBugsAndChores,
				nextStoryNumber: nextNumberAfter(data),
				privateRepos: project.privateRepos,
				createdAt: project.createdAt,
			},
			labels: data.labels.map(l => ({ name: l.name, color: l.color })),
			epics: data.epics.map(e => ({ label: e.label, description: e.description, createdAt: e.createdAt })),
		}),
	)
	try {
		let done = 0
		for (const stories of chunkExportStories(data.stories)) {
			await post({ type: 'exportStories', projectId, importToken, stories })
			done += stories.length
			onProgress(done)
		}
		await sendBlockers({ projectId, importToken }, data.stories)
	} catch (error) {
		await post({ type: 'abort', projectId, importToken }).catch(() => undefined)
		throw error
	}
	sessionStorage.setItem(importResultKey(projectId), resultLine(exportSummary(data), project.pointScale))
	return projectId
}

export async function runPivotalImport(
	name: string,
	plan: ImportPlan,
	{ rewriteLinks }: ImportOptions,
	onProgress: (done: number) => void,
): Promise<string> {
	const { projectId, importToken } = StartResponse.parse(
		await post({
			type: 'start',
			name,
			projectStart: plan.projectStart,
			iterationLength: plan.iterationLength,
			velocity: plan.velocity,
			pointScale: plan.pointScale,
			estimateBugsAndChores: plan.estimateBugsAndChores,
			labels: plan.labels,
			nextStoryNumber: plan.stories.length + 1,
		}),
	)
	const board = `${window.location.origin}/tracker/${projectId}`
	try {
		const { stories: linked, epics } = rewriteLinks ? linkToImported(plan, number => storyLink(board, number)) : plan
		if (epics.length > 0) await post({ type: 'epics', projectId, importToken, epics })
		let done = 0
		for (const stories of chunkStories(linked)) {
			await post({ type: 'stories', projectId, importToken, stories })
			done += stories.length
			onProgress(done)
		}
		await sendBlockers({ projectId, importToken }, linked)
	} catch (error) {
		await post({ type: 'abort', projectId, importToken }).catch(() => undefined)
		throw error
	}
	sessionStorage.setItem(importResultKey(projectId), resultLine(plan.summary, plan.pointScale))
	return projectId
}

export function PivotalDropZone({ onFile }: { onFile: (file: File) => void }) {
	const [dragging, setDragging] = useState(false)

	const onDrop = (event: DragEvent<HTMLLabelElement>) => {
		event.preventDefault()
		setDragging(false)
		const file = event.dataTransfer.files[0]
		if (file) onFile(file)
	}

	return (
		<label
			onDragOver={event => {
				event.preventDefault()
				setDragging(true)
			}}
			onDragLeave={() => setDragging(false)}
			onDrop={onDrop}
			className={cn(
				'group flex min-h-36 cursor-pointer flex-col justify-between gap-6 rounded-lg border border-dashed p-5 transition-colors',
				'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-500 has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-slate-950',
				dragging ? 'border-blue-400 bg-blue-500/10' : 'border-slate-600 hover:border-slate-400 hover:bg-slate-800/40',
			)}
		>
			<span
				className={cn(
					'flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition-colors',
					dragging ? 'bg-blue-500/20 text-blue-300' : 'bg-slate-800 text-slate-300 group-hover:text-slate-100',
				)}
			>
				<Upload className='h-4 w-4' />
			</span>
			<span>
				<span className='block text-base font-medium text-slate-100'>Start from a Pivotal Tracker export</span>
				<span className='mt-1 block text-xs text-slate-500'>Drop the .csv, or an opentracker .json</span>
			</span>
			<input
				type='file'
				accept='.csv,text/csv,.json,application/json'
				className='sr-only'
				onChange={event => {
					const file = event.target.files?.[0]
					if (file) onFile(file)
					event.target.value = ''
				}}
			/>
		</label>
	)
}

export function PivotalFileSummary({
	file,
	progress,
	error,
	onRemove,
}: {
	file: PivotalFile
	progress: ImportProgress
	error: string | null
	onRemove: () => void
}) {
	const message = file.status === 'invalid' ? file.error : error
	const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0

	return (
		<div className={cn('overflow-hidden rounded-lg border bg-slate-900/60', message ? 'border-red-500/50' : 'border-slate-700')}>
			<div className='flex items-start gap-3 px-3.5 py-3'>
				<FileText className={cn('mt-0.5 h-4 w-4 shrink-0', message ? 'text-red-400' : 'text-blue-400')} />
				<div className='min-w-0 flex-1'>
					<p className='truncate text-sm text-slate-200' title={file.name}>
						{file.name}
					</p>
					{file.status === 'ready' && <p className='mt-0.5 text-xs text-slate-400'>{summaryLine(file.summary)}</p>}
					{message && (
						<p role='alert' className='mt-1 text-xs leading-relaxed text-red-300'>
							{message}
						</p>
					)}
				</div>
				{!progress && (
					<button
						type='button'
						onClick={onRemove}
						aria-label='Remove file'
						className='-m-1 rounded p-1 text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500'
					>
						<X className='h-4 w-4' />
					</button>
				)}
			</div>
			{progress && (
				<div
					className='h-1 bg-slate-800'
					role='progressbar'
					aria-label='Import progress'
					aria-valuemin={0}
					aria-valuemax={progress.total}
					aria-valuenow={progress.done}
				>
					<div className='h-full bg-blue-500 transition-[width] duration-300 ease-out' style={{ width: `${percent}%` }} />
				</div>
			)}
		</div>
	)
}
