import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFetcher, useFetchers, useSubmit } from 'react-router'
import { z } from 'zod'
import { X, Link2, Copy, Check, Trash2, Calendar, Pencil, Eye, OctagonX } from 'lucide-react'
import { cn } from '~/lib/utils'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Textarea } from '~/components/ui/textarea'
import { Input } from '~/components/ui/input'
import { Markdown } from '~/components/ui/markdown'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { isProofUrl } from '~/utils/proof-url'
import { storyLink } from '~/utils/story-link'
import { parseTasks, setTaskDone } from '~/utils/tasks'
import { storyTypeConfig, storyStateConfig } from './constants'
import { inDialog, pickerPoints, useBoardViewer } from './BoardAccess'
import { isEstimable } from '~/utils/project-settings'
import { BlockedField, BlocksField, confirmAcceptBlocked, keptPicking, type BlockedPicking, type useBlocked } from './Blocked'
import { CommentSection } from './CommentSection'
import { SaveMark } from './SaveMark'
import { StoryHistory } from './StoryHistory'
import { StoryLabels } from './StoryLabels'
import { DraftNote } from './DraftNote'
import { forgetStory, useKeptFocus, wasFocused } from './open-fields'
import { fieldFetcherKey, useAutosaveField } from './use-autosave-field'
import { useCommentFetcher } from './use-comment-fetcher'
import { PivotalId } from './PivotalId'
import { OwnersField, RequesterField } from './StoryPeople'
import type { Story, StoryType, StoryState, Label } from './types'

const TaskTick = z.object({ type: z.literal('toggleTask'), storyId: z.string(), line: z.number(), done: z.boolean() })
const taskFetcherKey = (storyId: string, line: number) => `task-${storyId}-${line}`

const STORY_TYPES = ['feature', 'bug', 'chore', 'release'] as const satisfies readonly StoryType[]
const STORY_STATES = Object.keys(storyStateConfig) as StoryState[]
const asStoryType = (value: string): StoryType => STORY_TYPES.find(t => t === value) ?? 'feature'
const asStoryState = (value: string): StoryState => STORY_STATES.find(s => s === value) ?? 'unscheduled'

const rowClass = 'flex items-center gap-2 px-3 py-2 border-b border-slate-700'
const rowLabel = 'w-32 shrink-0 text-xs text-slate-400 uppercase tracking-wide'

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

/** Esc in a field undoes that field's edit; it never reaches the card, which would close. */
function escapeReverts(e: React.KeyboardEvent<HTMLElement>, revert: () => void) {
	if (e.key !== 'Escape') return false
	e.preventDefault()
	e.stopPropagation()
	revert()
	e.currentTarget.blur()
	return true
}

interface ExpandedStoryDetailsProps {
	story: Story
	blocked: ReturnType<typeof useBlocked>
	allLabels: Label[]
	onClose: () => void
}

export function ExpandedStoryDetails({ story, blocked, allLabels, onClose }: ExpandedStoryDetailsProps) {
	const deleteFetcher = useFetcher()
	const submit = useSubmit()
	const pendingTicks = useTaskTicks(story.id)
	const description = useAutosaveField(story, 'description')
	const storyType = useAutosaveField(story, 'storyType')
	const state = useAutosaveField(story, 'state')
	const { isClosing, isBusy, close } = useCommentFetcher(story.id)
	const points = useAutosaveField(story, 'points')
	const { pointValues, estimateBugsAndChores } = useBoardViewer()
	const deadline = useAutosaveField(story, 'deadline')
	const proofUrl = useAutosaveField(story, 'proofUrl')
	const [proofUrlInvalid, setProofUrlInvalid] = useState(false)
	// 'asked' takes the focus; 'draft' opened itself to show text that is not saved
	const [editor, setEditor] = useState<'closed' | 'asked' | 'draft'>('closed')
	const isEditingDescription = editor !== 'closed'
	const editorRef = useRef<HTMLTextAreaElement>(null)
	const descriptionKey = fieldFetcherKey(story.id, 'description')
	useLayoutEffect(() => {
		if (description.editing || wasFocused(descriptionKey)) setEditor(open => (open === 'closed' ? 'draft' : open))
	}, [description.editing, descriptionKey])
	useKeptFocus(descriptionKey, editorRef, isEditingDescription)
	const [copied, setCopied] = useState<'id' | 'link' | null>(null)
	const [picking, setPicking] = useState<BlockedPicking>(null)
	useLayoutEffect(() => setPicking(open => open ?? keptPicking(story.id)), [story.id])
	const blockedShown = blocked.blockedReason !== null || blocked.blockers.length > 0 || picking !== null
	const markBlockedRef = useRef<HTMLButtonElement>(null)
	const wasBlockedShown = useRef(blockedShown)
	// The last blocker, or a picker closed with nothing picked, takes the focus with it
	useEffect(() => {
		if (wasBlockedShown.current && !blockedShown && document.activeElement === document.body) {
			markBlockedRef.current?.focus({ preventScroll: true })
		}
		wasBlockedShown.current = blockedShown
	}, [blockedShown])

	const type = asStoryType(storyType.value)
	const shownState = isClosing ? 'closed' : asStoryState(state.value)
	// An accepted story can't be closed
	const pickableStates = STORY_STATES.filter(s => s !== 'closed' || (story.state !== 'accepted' && shownState !== 'accepted'))
	const config = storyTypeConfig[type]
	const Icon = config.icon

	const copy = async (kind: 'id' | 'link', text: string) => {
		await navigator.clipboard.writeText(text)
		setCopied(kind)
		setTimeout(() => setCopied(current => (current === kind ? null : current)), 1500)
	}

	// Esc closes the card unless a field used it to undo an edit; every field has already saved on blur.
	// React listens on the document too, so a field's stopPropagation can't stop this listener; defaultPrevented can
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && !e.defaultPrevented && !inDialog(e.target)) onClose()
		}
		document.addEventListener('keydown', handleKeyDown)
		return () => document.removeEventListener('keydown', handleKeyDown)
	}, [onClose])

	// Hide if delete is pending - MUST be after all hooks
	if (deleteFetcher.state !== 'idle') {
		return null
	}

	const handleDelete = () => {
		if (confirm('Delete this story?')) {
			forgetStory(story.id)
			// Close the expanded view before submitting delete
			onClose()
			deleteFetcher.submit(jsonToFormData({ type: 'delete', storyId: story.id }), { method: 'POST' })
		}
	}

	const commitProofUrl = (value?: string) => {
		const next = (value ?? proofUrl.value).trim()
		if (next && !isProofUrl(next)) {
			setProofUrlInvalid(true)
			return
		}
		setProofUrlInvalid(false)
		proofUrl.commit(value)
	}

	// The edit in progress as typed; otherwise the saved text with in-flight ticks applied
	const shownDescription = description.editing
		? description.value
		: [...pendingTicks].reduce((text, [line, done]) => setTaskDone(text, line, done), description.value)

	const toggleTask = (line: number, done: boolean) => {
		// An unsaved edit (one that failed to save) takes the tick with it
		if (description.editing) {
			description.commit(setTaskDone(description.value, line, done))
			return
		}
		const task = parseTasks(story.description).find(t => t.line === line)
		if (!task || pendingTicks.has(line)) return
		submit(jsonToFormData({ type: 'toggleTask', storyId: story.id, line, text: task.text, done }), {
			method: 'POST',
			navigate: false,
			fetcherKey: taskFetcherKey(story.id, line),
			// Render the tick in this event, so the controlled checkbox doesn't flick back
			flushSync: true,
		})
	}

	return (
		<div>
			<div className='bg-slate-800 border-b border-slate-600 text-slate-200'>
				{/* Action Bar */}
				<div className='flex items-center gap-2 px-3 py-2 border-b border-slate-700 bg-slate-900'>
					<Link2 className='h-4 w-4 text-slate-500' />
					<span className='text-xs font-mono text-slate-400 bg-slate-700 border border-slate-700 px-2 py-0.5 rounded'>
						TR-{story.number}
					</span>
					<button
						type='button'
						onClick={() => copy('id', `TR-${story.number}`)}
						className='p-2 hover:bg-slate-700 rounded transition-colors'
						title={copied === 'id' ? 'Copied' : 'Copy ID'}
						aria-label='Copy story ID'
					>
						{copied === 'id' ? (
							<Check className='h-3.5 w-3.5 text-emerald-400' />
						) : (
							<Copy className='h-3.5 w-3.5 text-slate-500' />
						)}
					</button>
					<button
						type='button'
						onClick={() => copy('link', storyLink(window.location.href, story.number))}
						className='p-2 hover:bg-slate-700 rounded transition-colors'
						title={copied === 'link' ? 'Copied' : 'Copy link to story'}
						aria-label='Copy link to story'
					>
						{copied === 'link' ? (
							<Check className='h-3.5 w-3.5 text-emerald-400' />
						) : (
							<Link2 className='h-3.5 w-3.5 text-slate-500' />
						)}
					</button>
					<button
						type='button'
						onClick={handleDelete}
						className='p-2 hover:bg-red-500/15 rounded transition-colors'
						title='Delete'
						aria-label='Delete story'
					>
						<Trash2 className='h-3.5 w-3.5 text-slate-500 hover:text-red-400' />
					</button>
					{/* Last in the row, so nothing slides under the pointer when it hides */}
					{!blockedShown && (
						<button
							ref={markBlockedRef}
							type='button'
							onClick={() => setPicking('add')}
							className='p-2 hover:bg-slate-700 rounded transition-colors group/block'
							title='Mark blocked'
							aria-label='Mark blocked'
						>
							<OctagonX className='h-3.5 w-3.5 text-slate-500 group-hover/block:text-red-400' />
						</button>
					)}
					<div className='flex-1' />
					<button
						type='button'
						onClick={onClose}
						className='h-8 w-8 inline-flex items-center justify-center text-slate-400 hover:text-slate-100 hover:bg-slate-700 rounded transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
						aria-label='Collapse story'
						title='Collapse (Esc)'
					>
						<X className='h-4 w-4' />
					</button>
				</div>

				{blockedShown && <BlockedField story={story} blocked={blocked} picking={picking} onPicking={setPicking} />}

				{/* Metadata Table */}
				<div className='border-b border-slate-700'>
					<div className={rowClass}>
						<span className={rowLabel}>Story Type</span>
						<div className={config.color}>
							<Icon className='h-4 w-4' />
						</div>
						<Select value={type} onValueChange={v => storyType.commit(v)}>
							<SelectTrigger className='h-9 w-28 text-xs bg-slate-700 border-field' aria-label='Story type'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value='feature'>Feature</SelectItem>
								<SelectItem value='bug'>Bug</SelectItem>
								<SelectItem value='chore'>Chore</SelectItem>
								<SelectItem value='release'>Release</SelectItem>
							</SelectContent>
						</Select>
						<SaveMark status={storyType.status} error={storyType.error} field='Story type' />
					</div>

					{/* Releases carry no points; switching to one clears them on the server */}
					{isEstimable(type, { estimateBugsAndChores }) && (
						<div className={rowClass}>
							<span className={rowLabel}>Points</span>
							<Select value={points.value} onValueChange={v => points.commit(v)}>
								<SelectTrigger className='h-9 w-28 text-xs bg-slate-700 border-field' aria-label='Points'>
									<SelectValue placeholder='Unestimated' />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value='unestimated'>Unestimated</SelectItem>
									{pickerPoints(pointValues, story.points).map(value => (
										<SelectItem key={value} value={String(value)}>
											{value}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<SaveMark status={points.status} error={points.error} field='Points' />
						</div>
					)}

					{type === 'release' && (
						<div className={rowClass}>
							<label htmlFor={`deadline-${story.id}`} className={rowLabel}>
								Deadline
							</label>
							<Calendar className='h-4 w-4 text-slate-400' />
							<Input
								id={`deadline-${story.id}`}
								type='date'
								value={deadline.value}
								onChange={e => deadline.change(e.target.value)}
								onBlur={() => deadline.commit()}
								onKeyDown={e => {
									if (escapeReverts(e, deadline.revert)) return
									if (e.key !== 'Enter') return
									e.preventDefault()
									deadline.commit()
								}}
								className='h-9 w-40 text-xs bg-slate-700 border-field'
							/>
							{deadline.value && (
								<button
									type='button'
									onClick={() => deadline.commit('')}
									className='p-1 hover:bg-slate-600 rounded text-slate-400 hover:text-slate-200'
									aria-label='Clear deadline'
									title='Clear deadline'
								>
									<X className='h-3.5 w-3.5' />
								</button>
							)}
							<SaveMark status={deadline.status} error={deadline.error} field='Deadline' />
						</div>
					)}

					<div className={rowClass}>
						<span className={rowLabel}>State</span>
						{story.state === 'closed' ? (
							<span className='text-xs text-slate-300'>{storyStateConfig.closed.label}</span>
						) : (
							<Select
								value={shownState}
								onValueChange={v => {
									if (isClosing) return
									// Without what is typed in the comment box, which stays there
									if (v === 'closed') return close('')
									if (v === 'accepted' && !confirmAcceptBlocked(blocked)) return
									state.commit(v)
								}}
							>
								<SelectTrigger
									aria-label='State'
									// While the list is shut a letter picks at once; one stray key must not close a story
									onKeyDown={e => {
										if (e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey) e.preventDefault()
									}}
									className={cn(
										'h-9 w-32 text-xs border',
										storyStateConfig[shownState].bgClass,
										storyStateConfig[shownState].textClass,
										'border-current/60',
									)}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{pickableStates.map(stateKey => {
										const stateConfig = storyStateConfig[stateKey]
										// Not while another state saves, which the close would then refuse
										const isOff = stateKey === 'closed' && (isBusy || state.status === 'saving')
										return (
											<SelectItem key={stateKey} value={stateKey} disabled={isOff}>
												<div className='flex items-center gap-2'>
													<span className={cn('w-2 h-2 rounded-full', stateConfig.dotClass)} />
													{stateConfig.label}
												</div>
											</SelectItem>
										)
									})}
								</SelectContent>
							</Select>
						)}
						<SaveMark status={isClosing ? 'saving' : state.status} error={state.error} field='State' />
					</div>

					{type !== 'release' && (
						<div className='flex items-start px-3 py-2 border-b border-slate-700'>
							<label htmlFor={`proof-${story.id}`} className={cn(rowLabel, 'pt-2.5')}>
								Proof
							</label>
							<div className='flex-1 min-w-0'>
								<div className='flex items-center gap-2'>
									<Input
										id={`proof-${story.id}`}
										type='url'
										inputMode='url'
										value={proofUrl.value}
										onChange={e => {
											proofUrl.change(e.target.value)
											setProofUrlInvalid(false)
										}}
										onBlur={() => commitProofUrl()}
										onKeyDown={e => {
											if (
												escapeReverts(e, () => {
													proofUrl.revert()
													setProofUrlInvalid(false)
												})
											)
												return
											if (e.key !== 'Enter') return
											e.preventDefault()
											commitProofUrl()
										}}
										placeholder='PR or preview URL'
										aria-invalid={proofUrlInvalid}
										aria-describedby={proofUrlInvalid ? `proof-error-${story.id}` : undefined}
										className={cn(
											'h-9 text-base md:text-xs bg-slate-700 border-field',
											proofUrlInvalid && 'border-red-400 focus-visible:ring-red-400',
										)}
									/>
									{proofUrl.value && (
										<button
											type='button'
											onClick={() => commitProofUrl('')}
											className='p-2 hover:bg-slate-600 rounded text-slate-400 hover:text-slate-200'
											aria-label='Clear proof link'
										>
											<X className='h-3.5 w-3.5' />
										</button>
									)}
									<SaveMark status={proofUrl.status} error={proofUrl.error} field='Proof' />
								</div>
								{proofUrlInvalid && (
									<p id={`proof-error-${story.id}`} role='alert' className='mt-1 text-xs text-red-300'>
										Use an http or https link.
									</p>
								)}
							</div>
						</div>
					)}

					<RequesterField story={story} />
					<OwnersField story={story} />
					{shownState !== 'accepted' && story.state !== 'closed' && <BlocksField storyId={story.id} />}
					{story.pivotalId !== null && (
						<div className='flex items-center gap-2 border-t border-slate-700 px-3 py-2'>
							<span className={rowLabel}>Pivotal id</span>
							<PivotalId id={story.pivotalId} />
						</div>
					)}
				</div>

				{/* Description */}
				<div className='px-3 py-3 border-b border-slate-700'>
					<div className='flex items-center gap-2 mb-2'>
						<span className='text-xs text-slate-400 uppercase tracking-wide'>Description</span>
						<SaveMark status={description.status} error={description.error} field='Description' draft={description.overtaken} />
						<div className='flex-1' />
						<button
							type='button'
							// Keep focus in the textarea, so its blur doesn't race this click
							onMouseDown={e => e.preventDefault()}
							onClick={() => {
								if (isEditingDescription) description.commit()
								setEditor(isEditingDescription ? 'closed' : 'asked')
							}}
							className='p-1 hover:bg-slate-700 rounded transition-colors'
							title={isEditingDescription ? 'Preview' : 'Edit'}
							aria-label={isEditingDescription ? 'Preview description' : 'Edit description'}
						>
							{isEditingDescription ? (
								<Eye className='h-3.5 w-3.5 text-slate-400' />
							) : (
								<Pencil className='h-3.5 w-3.5 text-slate-400' />
							)}
						</button>
					</div>
					{isEditingDescription ? (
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
					) : shownDescription ? (
						<div
							className='min-h-[80px] p-3 bg-slate-700/50 rounded-md border border-slate-700 cursor-pointer hover:border-slate-600 transition-colors'
							onClick={() => setEditor('asked')}
						>
							<Markdown gfm onToggleTask={toggleTask}>
								{shownDescription}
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
				</div>

				{/* Labels */}
				<div className='px-3 py-3'>
					<div className='flex items-center justify-between mb-2'>
						<span className='text-xs text-slate-400 uppercase tracking-wide'>Labels</span>
					</div>
					<StoryLabels storyId={story.id} labels={story.labels} allLabels={allLabels} />
				</div>

				{/* Comments - lazy-loaded when story is expanded */}
				<CommentSection storyId={story.id} state={story.state} comments={story.comments} commentCount={story.commentCount} />

				<StoryHistory storyId={story.id} />
			</div>
		</div>
	)
}
