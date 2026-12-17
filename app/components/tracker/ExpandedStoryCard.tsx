import { useState, useEffect, useRef } from 'react'
import { useFetcher, useFetchers, useRevalidator, useSubmit } from 'react-router'
import { z } from 'zod'
import { Plus, X, Link2, Copy, Check, Trash2, Calendar, Pencil, Eye, OctagonX } from 'lucide-react'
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
import { inDialog } from './BoardAccess'
import { BlockedBanner, BlockedForm, confirmAcceptBlocked, useBlockedReason } from './Blocked'
import { CommentSection } from './CommentSection'
import { StoryLabels } from './StoryLabels'
import { changedStoryFields } from './story-update'
import { UserAvatar, useCurrentUserEmail } from './UserAvatar'
import type { Story, StoryType, StoryState, Label } from './types'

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
	// A refused tick (409) skips revalidation, so reload once to show what the server has
	const revalidator = useRevalidator()
	const handled = useRef(new WeakSet<object>())
	const unhandled: object[] = []
	for (const f of fetchers) {
		const response: unknown = f.data
		if (f.state !== 'idle' || typeof response !== 'object' || response === null) continue
		if ('error' in response && !handled.current.has(response)) unhandled.push(response)
	}
	useEffect(() => {
		if (unhandled.length === 0) return
		for (const response of unhandled) handled.current.add(response)
		void revalidator.revalidate()
	})
	return pending
}

interface ExpandedStoryDetailsProps {
	story: Story
	allLabels: Label[]
	onClose: () => void
}

export function ExpandedStoryDetails({ story, allLabels, onClose }: ExpandedStoryDetailsProps) {
	const fetcher = useFetcher()
	const deleteFetcher = useFetcher()
	const submit = useSubmit()
	const pendingTicks = useTaskTicks(story.id)
	const [description, setDescription] = useState(story.description)
	const [storyType, setStoryType] = useState<StoryType>(story.type)
	const [state, setState] = useState<StoryState>(story.state)
	const [points, setPoints] = useState<string>(story.points?.toString() ?? 'unestimated')
	const [deadline, setDeadline] = useState<string>(story.deadline ?? '')
	const [proofUrl, setProofUrl] = useState<string>(story.proofUrl ?? '')
	const [proofUrlInvalid, setProofUrlInvalid] = useState(false)
	const [isDirty, setIsDirty] = useState(false)
	const [isEditingDescription, setIsEditingDescription] = useState(false)
	const requesterEmail = useCurrentUserEmail()
	const [copied, setCopied] = useState<'id' | 'link' | null>(null)
	const blocked = useBlockedReason(story)
	const [editingBlocked, setEditingBlocked] = useState(false)

	const copy = async (kind: 'id' | 'link', text: string) => {
		await navigator.clipboard.writeText(text)
		setCopied(kind)
		setTimeout(() => setCopied(current => (current === kind ? null : current)), 1500)
	}

	const config = storyTypeConfig[storyType]
	const Icon = config.icon

	// CRITICAL FIX: All hooks MUST be called before any conditional returns (Rules of Hooks)
	// Track fetcher completion to reset isDirty and close card on success
	useEffect(() => {
		if (fetcher.state === 'idle' && fetcher.data?.success) {
			setIsDirty(false)
			onClose()
		}
	}, [fetcher.state, fetcher.data, onClose])

	// The story as it was when editing began; Save diffs against it, so live updates underneath aren't reverted
	const baseline = useRef(story)

	// Follow saved changes (an agent's edit, a revalidation) unless there are unsaved edits
	useEffect(() => {
		if (!isDirty) {
			baseline.current = story
			setDescription(story.description)
			setStoryType(story.type)
			setState(story.state)
			setPoints(story.points?.toString() ?? 'unestimated')
			setDeadline(story.deadline ?? '')
			setProofUrl(story.proofUrl ?? '')
		}
	}, [story, isDirty])

	// ESC key to close expanded card
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape' && !inDialog(e.target)) {
				// Check for unsaved changes before closing
				if (isDirty && !confirm('You have unsaved changes. Discard them?')) {
					return
				}
				onClose()
			}
		}

		document.addEventListener('keydown', handleKeyDown)
		return () => document.removeEventListener('keydown', handleKeyDown)
	}, [isDirty, onClose])

	// Hide if delete is pending - MUST be after all hooks
	if (deleteFetcher.state !== 'idle') {
		return null
	}

	const handleSave = () => {
		if (proofUrl.trim() && !isProofUrl(proofUrl.trim())) {
			setProofUrlInvalid(true)
			return
		}
		const changes = changedStoryFields(baseline.current, { description, storyType, state, points, deadline, proofUrl })
		if (changes.state === 'accepted' && !confirmAcceptBlocked(blocked.reason)) return
		fetcher.submit(jsonToFormData({ type: 'update', storyId: story.id, ...changes }), { method: 'POST' })
		// Don't set isDirty(false) here - wait for success in useEffect
	}

	const handleCancel = () => {
		// HIGH PRIORITY FIX #4: Confirm before discarding unsaved changes
		if (isDirty && !confirm('You have unsaved changes. Discard them?')) {
			return
		}
		setDescription(story.description)
		setStoryType(story.type)
		setState(story.state)
		setPoints(story.points?.toString() ?? 'unestimated')
		setDeadline(story.deadline ?? '')
		setProofUrl(story.proofUrl ?? '')
		setIsDirty(false)
		onClose()
	}

	const handleDelete = () => {
		if (confirm('Delete this story?')) {
			// CRITICAL FIX #3: Close expanded view BEFORE submitting delete
			onClose()
			deleteFetcher.submit(jsonToFormData({ type: 'delete', storyId: story.id }), { method: 'POST' })
		}
	}

	const markDirty = () => setIsDirty(true)

	// Saved text with in-flight ticks applied; unsaved edits show as typed
	const shownDescription = isDirty
		? description
		: [...pendingTicks].reduce((text, [line, done]) => setTaskDone(text, line, done), story.description)

	const toggleTask = (line: number, done: boolean) => {
		// Unsaved edits: the tick is part of the edit and saves with it
		if (isDirty) {
			setDescription(setTaskDone(description, line, done))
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
						onClick={handleDelete}
						className='p-2 hover:bg-red-100 rounded transition-colors'
						title='Delete'
						aria-label='Delete story'
					>
						<Trash2 className='h-3.5 w-3.5 text-slate-500 hover:text-red-500' />
					</button>
					{/* Last in the row, so nothing slides under the pointer when it hides */}
					{blocked.reason === null && !editingBlocked && (
						<button
							type='button'
							onClick={() => setEditingBlocked(true)}
							className='p-2 hover:bg-slate-700 rounded transition-colors group/block'
							title='Mark blocked'
							aria-label='Mark blocked'
						>
							<OctagonX className='h-3.5 w-3.5 text-slate-500 group-hover/block:text-red-400' />
						</button>
					)}
					<div className='flex-1' />
					<button
						onClick={handleCancel}
						className='px-3 py-1 text-xs font-medium text-slate-300 hover:bg-slate-700 rounded transition-colors'
					>
						Cancel
					</button>
					<button
						onClick={handleSave}
						disabled={!isDirty}
						className={cn(
							'px-3 py-1 text-xs font-medium rounded transition-colors',
							isDirty ? 'bg-blue-600 hover:bg-blue-500 text-white' : 'bg-slate-700 text-slate-500 cursor-not-allowed',
						)}
					>
						Save
					</button>
				</div>

				{editingBlocked ? (
					<BlockedForm
						initial={blocked.reason ?? ''}
						onSave={reason => {
							blocked.setReason(reason)
							setEditingBlocked(false)
						}}
						onCancel={() => setEditingBlocked(false)}
					/>
				) : (
					blocked.reason !== null && (
						<BlockedBanner
							reason={blocked.reason}
							onEdit={() => setEditingBlocked(true)}
							onUnblock={() => blocked.setReason(null)}
						/>
					)
				)}

				{/* Metadata Table */}
				<div className='border-b border-slate-700'>
					{/* Story Type */}
					<div className='flex items-center px-3 py-2 border-b border-slate-700'>
						<span className='w-32 text-xs text-slate-400 uppercase tracking-wide'>Story Type</span>
						<div className='flex items-center gap-2'>
							<div className={config.color}>
								<Icon className='h-4 w-4' />
							</div>
							<Select
								value={storyType}
								onValueChange={v => {
									setStoryType(v as StoryType)
									// Clear points when switching to release (releases don't have points)
									if (v === 'release') {
										setPoints('unestimated')
									}
									markDirty()
								}}
							>
								<SelectTrigger className='h-9 w-28 text-xs bg-slate-700 border-slate-700'>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value='feature'>Feature</SelectItem>
									<SelectItem value='bug'>Bug</SelectItem>
									<SelectItem value='chore'>Chore</SelectItem>
									<SelectItem value='release'>Release</SelectItem>
								</SelectContent>
							</Select>
						</div>
					</div>

					{/* Points - not shown for releases */}
					{storyType !== 'release' && (
						<div className='flex items-center px-3 py-2 border-b border-slate-700'>
							<span className='w-32 text-xs text-slate-400 uppercase tracking-wide'>Points</span>
							<Select
								value={points}
								onValueChange={v => {
									setPoints(v)
									markDirty()
								}}
							>
								<SelectTrigger className='h-9 w-28 text-xs bg-slate-700 border-slate-700'>
									<SelectValue placeholder='Unestimated' />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value='unestimated'>Unestimated</SelectItem>
									<SelectItem value='1'>1</SelectItem>
									<SelectItem value='2'>2</SelectItem>
									<SelectItem value='4'>4</SelectItem>
									<SelectItem value='8'>8</SelectItem>
								</SelectContent>
							</Select>
						</div>
					)}

					{/* Deadline - only for releases */}
					{storyType === 'release' && (
						<div className='flex items-center px-3 py-2 border-b border-slate-700'>
							<span className='w-32 text-xs text-slate-400 uppercase tracking-wide'>Deadline</span>
							<div className='flex items-center gap-2'>
								<Calendar className='h-4 w-4 text-slate-400' />
								<Input
									type='date'
									value={deadline}
									onChange={e => {
										setDeadline(e.target.value)
										markDirty()
									}}
									className='h-9 w-36 text-xs bg-slate-700 border-slate-700'
								/>
								{deadline && (
									<button
										onClick={() => {
											setDeadline('')
											markDirty()
										}}
										className='p-1 hover:bg-slate-600 rounded text-slate-400 hover:text-slate-200'
										title='Clear deadline'
									>
										<X className='h-3.5 w-3.5' />
									</button>
								)}
							</div>
						</div>
					)}

					{/* State */}
					<div className='flex items-center px-3 py-2 border-b border-slate-700'>
						<span className='w-32 text-xs text-slate-400 uppercase tracking-wide'>State</span>
						<div className='flex items-center gap-2'>
							<Select
								value={state}
								onValueChange={v => {
									setState(v as StoryState)
									markDirty()
								}}
							>
								<SelectTrigger
									className={cn(
										'h-9 w-32 text-xs border',
										storyStateConfig[state].bgClass,
										storyStateConfig[state].textClass,
										storyStateConfig[state].borderClass,
									)}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{(Object.keys(storyStateConfig) as StoryState[]).map(stateKey => {
										const config = storyStateConfig[stateKey]
										return (
											<SelectItem key={stateKey} value={stateKey}>
												<div className='flex items-center gap-2'>
													<span className={cn('w-2 h-2 rounded-full', config.bgClass.replace('/20', ''))} />
													{config.label}
												</div>
											</SelectItem>
										)
									})}
								</SelectContent>
							</Select>
						</div>
					</div>

					{storyType !== 'release' && (
						<div className='flex items-start px-3 py-2 border-b border-slate-700'>
							<label
								htmlFor={`proof-${story.id}`}
								className='w-32 shrink-0 pt-2.5 text-xs text-slate-400 uppercase tracking-wide'
							>
								Proof
							</label>
							<div className='flex-1 min-w-0'>
								<div className='flex items-center gap-2'>
									<Input
										id={`proof-${story.id}`}
										type='url'
										inputMode='url'
										value={proofUrl}
										onChange={e => {
											setProofUrl(e.target.value)
											setProofUrlInvalid(false)
											markDirty()
										}}
										onKeyDown={e => {
											if (e.key !== 'Enter') return
											e.preventDefault()
											handleSave()
										}}
										placeholder='PR or preview URL'
										aria-invalid={proofUrlInvalid}
										aria-describedby={proofUrlInvalid ? `proof-error-${story.id}` : undefined}
										className={cn(
											'h-9 text-base md:text-xs bg-slate-700 border-slate-700',
											proofUrlInvalid && 'border-red-400 focus-visible:ring-red-400',
										)}
									/>
									{proofUrl && (
										<button
											type='button'
											onClick={() => {
												setProofUrl('')
												setProofUrlInvalid(false)
												markDirty()
											}}
											className='p-2 hover:bg-slate-600 rounded text-slate-400 hover:text-slate-200'
											aria-label='Clear proof link'
										>
											<X className='h-3.5 w-3.5' />
										</button>
									)}
								</div>
								{proofUrlInvalid && (
									<p id={`proof-error-${story.id}`} role='alert' className='mt-1 text-xs text-red-300'>
										Use an http or https link.
									</p>
								)}
							</div>
						</div>
					)}

					{/* Requester */}
					<div className='flex items-center px-3 py-2 border-b border-slate-700'>
						<span className='w-32 shrink-0 text-xs text-slate-400 uppercase tracking-wide'>Requester</span>
						<div className='flex items-center gap-2 min-w-0'>
							<UserAvatar email={requesterEmail} />
							<span className='text-xs text-slate-300 truncate'>{requesterEmail ?? 'You'}</span>
						</div>
					</div>

					{/* Owners (placeholder) */}
					<div className='flex items-center px-3 py-2'>
						<span className='w-32 text-xs text-slate-400 uppercase tracking-wide'>Owners</span>
						<div className='flex items-center gap-2'>
							<span className='text-xs text-slate-500'>&lt;none&gt;</span>
							<button className='p-2 hover:bg-slate-700 rounded' aria-label='Add owner'>
								<Plus className='h-3.5 w-3.5 text-slate-500' />
							</button>
						</div>
					</div>
				</div>

				{/* Description */}
				<div className='px-3 py-3 border-b border-slate-700'>
					<div className='flex items-center justify-between mb-2'>
						<span className='text-xs text-slate-400 uppercase tracking-wide'>Description</span>
						<button
							onClick={() => setIsEditingDescription(!isEditingDescription)}
							className='p-1 hover:bg-slate-700 rounded transition-colors'
							title={isEditingDescription ? 'Preview' : 'Edit'}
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
							value={description}
							onChange={e => {
								setDescription(e.target.value)
								markDirty()
							}}
							placeholder='Add a description... (Markdown supported)'
							className='min-h-[200px] text-sm bg-slate-700 border-slate-700 focus:border-blue-400'
							rows={8}
						/>
					) : shownDescription ? (
						<div
							className='min-h-[80px] p-3 bg-slate-700/50 rounded-md border border-slate-700 cursor-pointer hover:border-slate-600 transition-colors'
							onClick={() => setIsEditingDescription(true)}
						>
							<Markdown gfm onToggleTask={toggleTask}>
								{shownDescription}
							</Markdown>
						</div>
					) : (
						<div
							className='min-h-[80px] p-3 bg-slate-700/50 rounded-md border border-slate-700 border-dashed cursor-pointer hover:border-slate-600 transition-colors flex items-center justify-center'
							onClick={() => setIsEditingDescription(true)}
						>
							<span className='text-sm text-slate-500'>Click to add a description...</span>
						</div>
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
				<CommentSection storyId={story.id} comments={story.comments} commentCount={story.commentCount} />
			</div>
		</div>
	)
}
