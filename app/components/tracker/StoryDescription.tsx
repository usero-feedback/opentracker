import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useFetchers, useSubmit } from 'react-router'
import { Eye, Loader2, Pencil } from 'lucide-react'
import { z } from 'zod'
import { Markdown } from '~/components/ui/markdown'
import { Textarea } from '~/components/ui/textarea'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { parseTasks, setTaskDone } from '~/utils/tasks'
import { DraftNote } from './DraftNote'
import { escapeReverts, isOpen, useKeptFocus, wasFocused } from './open-fields'
import { SaveMark } from './SaveMark'
import { fieldFetcherKey, useAutosaveField } from './use-autosave-field'
import type { LoadedDescription } from './use-description'
import type { DescribedStory, Story } from './types'

const TaskTick = z.object({ type: z.literal('toggleTask'), storyId: z.string(), line: z.number(), done: z.boolean() })
const taskFetcherKey = (storyId: string, line: number) => `task-${storyId}-${line}`

// Each line ticks on its own fetcher; the server applies it to the saved description, the card overlays it until then
function useTaskTicks(storyId: string) {
	const fetchers = useFetchers().filter(f => f.key.startsWith(`task-${storyId}-`))
	const pending = new Map<number, boolean>()
	for (const f of fetchers) {
		if (f.state === 'idle' || !f.formData) continue
		const tick = TaskTick.safeParse(formDataToJson(f.formData))
		if (tick.success && tick.data.storyId === storyId) pending.set(tick.data.line, tick.data.done)
	}
	return pending
}

/** Where a description goes until it has loaded, as tall as a short one. */
export function DescriptionPending({ failed, retry }: Pick<LoadedDescription, 'failed' | 'retry'>) {
	return (
		<div className='flex min-h-[80px] items-center justify-center rounded-md border border-slate-700 bg-slate-700/50 p-3'>
			{failed ? (
				<button
					type='button'
					onClick={retry}
					className='rounded py-1 text-xs text-slate-400 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
				>
					Not loaded. Try again
				</button>
			) : (
				<span role='status' aria-label='Loading description'>
					<Loader2 className='h-6 w-6 animate-spin text-slate-500' aria-hidden />
				</span>
			)}
		</div>
	)
}

function EditButton({
	isEditing,
	onClick,
}: {
	isEditing: boolean
	/** null until there is a text to edit */ onClick: (() => void) | null
}) {
	const Icon = isEditing ? Eye : Pencil
	return (
		<button
			type='button'
			disabled={onClick === null}
			// Keep focus in the textarea, so its blur doesn't race this click
			onMouseDown={e => e.preventDefault()}
			onClick={onClick ?? undefined}
			className='p-1 hover:bg-slate-700 rounded transition-colors disabled:pointer-events-none disabled:opacity-50'
			title={isEditing ? 'Preview' : 'Edit'}
			aria-label={isEditing ? 'Preview description' : 'Edit description'}
		>
			<Icon className='h-3.5 w-3.5 text-slate-400' />
		</button>
	)
}

function Section({ children, header }: { header: ReactNode; children: ReactNode }) {
	return (
		<div className='px-3 py-3 border-b border-slate-700'>
			<div className='flex items-center gap-2 mb-2'>
				<span className='text-xs text-slate-400 uppercase tracking-wide'>Description</span>
				{header}
			</div>
			{children}
		</div>
	)
}

/** The open card's description. Its editor, ticks and drafts only exist once the saved text is here, so nothing is saved over one unseen. */
export function DescriptionSection({ story, description }: { story: Story; description: LoadedDescription }) {
	const { loaded, isCurrent, failed, retry } = description
	// Once shown it stays, an edit and all, while a newer text loads; a card that only moved was shown before
	const [isShown, setIsShown] = useState(() => isCurrent || isOpen(fieldFetcherKey(story.id, 'description')))
	if (isCurrent && !isShown) setIsShown(true)
	const pending = <DescriptionPending failed={failed} retry={retry} />
	if (loaded && isShown)
		return <DescriptionField story={story} text={loaded.text} version={loaded.version} pending={isCurrent ? null : pending} />
	return (
		<Section
			header={
				<>
					<div className='flex-1' />
					<EditButton isEditing={false} onClick={null} />
				</>
			}
		>
			{pending}
		</Section>
	)
}

function DescriptionField({
	story,
	text,
	version,
	pending,
}: {
	story: Story
	text: string
	version: number
	/** Shown in place of a text that is out of date, unless it is being edited */
	pending: ReactNode
}) {
	const submit = useSubmit()
	const described = useMemo<DescribedStory>(
		() => ({ ...story, description: text, updatedAt: new Date(version) }),
		[story, text, version],
	)
	const description = useAutosaveField(described, 'description')
	const pendingTicks = useTaskTicks(story.id)
	// 'asked' takes the focus; 'draft' opened itself to show text that is not saved
	const [editor, setEditor] = useState<'closed' | 'asked' | 'draft'>('closed')
	const isEditing = editor !== 'closed'
	const editorRef = useRef<HTMLTextAreaElement>(null)
	const key = fieldFetcherKey(story.id, 'description')
	useLayoutEffect(() => {
		if (description.editing || wasFocused(key)) setEditor(open => (open === 'closed' ? 'draft' : open))
	}, [description.editing, key])
	useKeptFocus(key, editorRef, isEditing)

	// The edit in progress as typed; otherwise the saved text with in-flight ticks applied
	const shown = description.editing
		? description.value
		: [...pendingTicks].reduce((text, [line, done]) => setTaskDone(text, line, done), description.value)

	const toggleTask = (line: number, done: boolean) => {
		// An unsaved edit (one that failed to save) takes the tick with it
		if (description.editing) {
			description.commit(setTaskDone(description.value, line, done))
			return
		}
		const task = parseTasks(text).find(t => t.line === line)
		if (!task || pendingTicks.has(line)) return
		submit(jsonToFormData({ type: 'toggleTask', storyId: story.id, line, text: task.text, done }), {
			method: 'POST',
			navigate: false,
			fetcherKey: taskFetcherKey(story.id, line),
			// Render the tick in this event, so the controlled checkbox doesn't flick back
			flushSync: true,
		})
	}

	const isWaiting = pending !== null && !isEditing && !description.editing
	return (
		<Section
			header={
				<>
					<SaveMark status={description.status} error={description.error} field='Description' draft={description.overtaken} />
					<div className='flex-1' />
					<EditButton
						isEditing={isEditing}
						onClick={
							isWaiting
								? null
								: () => {
										if (isEditing) description.commit()
										setEditor(isEditing ? 'closed' : 'asked')
									}
						}
					/>
				</>
			}
		>
			{isEditing ? (
				<Textarea
					ref={editorRef}
					autoFocus={editor === 'asked'}
					value={description.value}
					onChange={e => description.change(e.target.value)}
					// Saves but stays open: collapsing on blur would move whatever was just clicked
					onBlur={() => description.commit()}
					onKeyDown={e => {
						if (
							escapeReverts(e, () => {
								description.revert()
								setEditor('closed')
							})
						)
							return
						if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
							e.preventDefault()
							description.commit()
							setEditor('closed')
						}
					}}
					placeholder='Add a description... (Markdown supported)'
					aria-label='Description'
					className='min-h-[200px] text-sm bg-slate-700 border-field focus:border-blue-400'
					rows={8}
				/>
			) : isWaiting ? (
				pending
			) : shown ? (
				<div
					className='min-h-[80px] p-3 bg-slate-700/50 rounded-md border border-slate-700 cursor-pointer hover:border-slate-600 transition-colors'
					onClick={() => setEditor('asked')}
				>
					<Markdown gfm onToggleTask={toggleTask}>
						{shown}
					</Markdown>
				</div>
			) : (
				<div
					className='min-h-[80px] p-3 bg-slate-700/50 rounded-md border border-slate-700 border-dashed cursor-pointer hover:border-slate-600 transition-colors flex items-center justify-center'
					onClick={() => setEditor('asked')}
				>
					<span className='text-sm text-slate-500'>Click to add a description...</span>
				</div>
			)}
			{description.overtaken && (
				<DraftNote
					field='Description'
					onSaveDraft={description.saveDraft}
					onUseSaved={() => {
						description.revert()
						setEditor('closed')
					}}
				>
					{description.saved ? <Markdown gfm>{description.saved}</Markdown> : <span className='text-slate-500'>Empty</span>}
				</DraftNote>
			)}
		</Section>
	)
}
