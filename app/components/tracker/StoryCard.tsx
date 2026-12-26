import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ListChecks, MessageSquare } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link, useFetcher, useNavigate } from 'react-router'
import { cn } from '~/lib/utils'
import { jsonToFormData } from '~/utils/deserialise'
import { blockedBy, blockedText } from '~/utils/blockers'
import { labelChip } from '~/utils/label-colors'
import { isSettled } from '~/utils/story-position'
import { useAimedStory, useBoardPeople, useBoardViewer } from './BoardAccess'
import { OwnerStack, useShownOwners } from './OwnerStack'
import { BlockedMark, confirmAcceptBlocked, useBlocked } from './Blocked'
import { EpicMark } from './EpicMark'
import { getStateButton, stateLook, storyTypeConfig } from './constants'
import { EstimateButtons, needsEstimate } from './EstimateButtons'
import { ExpandedStoryDetails } from './ExpandedStoryCard'
import { ProofLink } from './ProofLink'
import { ReadOnlyStoryDetails } from './ReadOnlyStoryDetails'
import { RejectReason } from './RejectReason'
import { ReleaseDates } from './ReleaseDates'
import { SaveMark } from './SaveMark'
import { DraftNote } from './DraftNote'
import { focusCard, usedPointerLast } from './keyboard-drag'
import { useKeptFocus } from './open-fields'
import { useDescriptionInView } from './use-description'
import { fieldFetcherKey, useAutosaveField } from './use-autosave-field'
import { StartedBy } from './StartedBy'
import type { Label, Story, StoryState } from './types'

// Viewers see where a story is instead of the button that would move it on
function ReadOnlyState({ state }: { state: StoryState }) {
	if (state === 'unscheduled' || state === 'unstarted') return null
	const config = stateLook(state)
	return (
		<span
			className={cn(
				'shrink-0 mt-0.5 text-[11px] px-2 py-0.5 rounded border',
				config.bgClass,
				config.textClass,
				config.borderClass,
			)}
		>
			{config.label}
		</span>
	)
}

const fitHeight = (el: HTMLTextAreaElement) => {
	el.style.height = 'auto'
	el.style.height = `${el.scrollHeight}px`
}

// The open story's title: saves on blur or Enter, Esc puts back the saved title
function TitleField({ story, className }: { story: Story; className: string }) {
	const title = useAutosaveField(story, 'title')
	const ref = useRef<HTMLTextAreaElement>(null)
	useLayoutEffect(() => {
		if (ref.current) fitHeight(ref.current)
	}, [title.value])
	// Drawn in a phone's hidden tab it has no height until that tab shows
	useEffect(() => {
		const field = ref.current
		if (!field) return
		let width = field.clientWidth
		const observer = new ResizeObserver(() => {
			if (field.clientWidth === width) return
			width = field.clientWidth
			fitHeight(field)
		})
		observer.observe(field)
		return () => observer.disconnect()
	}, [])
	useKeptFocus(fieldFetcherKey(story.id, 'title'), ref)
	const isRelease = story.type === 'release'
	return (
		<div className='relative'>
			<textarea
				ref={ref}
				value={title.value}
				onChange={e => title.change(e.target.value)}
				onBlur={() => title.commit()}
				onKeyDown={e => {
					if (e.key === 'Escape') {
						// Undo the edit, not close the story
						e.preventDefault()
						e.stopPropagation()
						title.revert()
						e.currentTarget.blur()
					} else if (e.key === 'Enter') {
						e.preventDefault()
						title.commit()
						e.currentTarget.blur()
					}
				}}
				onClick={e => e.stopPropagation()}
				// Keep the drag sensors off the title so selecting text doesn't drag the card
				onPointerDown={e => e.stopPropagation()}
				onTouchStart={e => e.stopPropagation()}
				onInput={e => fitHeight(e.currentTarget)}
				rows={1}
				className={cn(
					'w-full text-xs leading-normal bg-transparent border border-transparent hover:border-slate-600 focus:border-blue-400 focus:outline-none px-1 py-0.5 rounded resize-none overflow-hidden',
					className,
					isRelease && 'font-semibold',
				)}
				aria-label='Story title'
			/>
			<SaveMark
				status={title.status}
				error={title.error}
				field='Title'
				draft={title.overtaken}
				className={cn('pointer-events-none', title.overtaken ? 'pl-1.5' : 'absolute -bottom-3.5 right-1')}
			/>
			{title.overtaken && (
				<DraftNote field='Title' onSaveDraft={title.saveDraft} onUseSaved={title.revert}>
					{title.saved}
				</DraftNote>
			)}
		</div>
	)
}

interface StoryCardProps {
	story: Story
	isSelected?: boolean
	onSelect?: (id: string, multi: boolean) => void
	isExpanded?: boolean
	onExpand?: (storyNumber: number | null) => void
	allLabels?: Label[]
	isDragOverlay?: boolean
	isOptimistic?: boolean
	/** Dimmed as far as it still reads, for finished work among the open */
	isQuiet?: boolean
	/** When a release should land at the current velocity */
	projectedDate?: Date
	/** Off where the list has no order of its own, as in an epic */
	draggable?: boolean
	/** Moves an icebox story to the top of the backlog */
	onPlan?: (story: Story) => void
	/** Away from the board: the card only links to its story there */
	to?: string
}

export function StoryCard({
	story,
	isSelected,
	onSelect,
	isExpanded,
	onExpand,
	allLabels,
	isDragOverlay,
	isOptimistic,
	isQuiet,
	projectedDate,
	draggable = true,
	onPlan,
	to,
}: StoryCardProps) {
	const viewer = useBoardViewer()
	const isAimed = useAimedStory() === story.id && !isDragOverlay
	const { estimateBugsAndChores } = viewer
	const readOnly = viewer.readOnly || to !== undefined
	const meId = useBoardPeople().me?.userId ?? null
	const { owners } = useShownOwners(story)
	// Keyed so a pending transition survives the card remounting in another group
	const fetcher = useFetcher({ key: `story-${story.id}` })
	const submittingRef = useRef(false)
	const busy = fetcher.state !== 'idle'
	useEffect(() => {
		if (!busy) submittingRef.current = false
	}, [busy])
	const config = storyTypeConfig[story.type]
	const Icon = config.icon
	const stateButton = getStateButton(story)
	const navigate = useNavigate()
	const blocking = useBlocked(story)
	const blocked = blockedText(blocking)

	// Accepted stories are locked, as in Pivotal, and closed ones are in no list
	const canDrag = !readOnly && draggable && !isSettled(story.state)
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: story.id,
		data: {
			iteration: story.iteration,
			story,
		},
		disabled: !canDrag,
	})

	const style = isDragOverlay ? undefined : { transform: CSS.Transform.toString(transform), transition }
	// The overlay copy and locked cards get no drag wiring; role and tabIndex stay the card's own
	const dragAttributes = isDragOverlay || !canDrag ? undefined : attributes
	// The pointer drags by the handle; the keyboard picks up the card, which is what has the focus
	const { onKeyDown: pickUp, ...pointerListeners } = (isDragOverlay ? undefined : listeners) ?? {}

	const cardRef = useRef<HTMLDivElement>(null)
	const setCardRef = useCallback(
		(card: HTMLDivElement | null) => {
			cardRef.current = card
			setNodeRef(card)
			setActivatorNodeRef(card)
		},
		[setNodeRef, setActivatorNodeRef],
	)

	const loadDescription = useDescriptionInView(story, cardRef, isExpanded === true)

	const [rejecting, setRejecting] = useState(false)
	const proofUrl = story.state === 'finished' || story.state === 'delivered' ? story.proofUrl : null

	const handleStateTransition = (action: string, reason = '') => {
		// A double click lands both clicks before the disabled state renders
		if (busy || submittingRef.current) return
		submittingRef.current = true
		fetcher.submit(jsonToFormData({ type: 'transition', storyId: story.id, action, reason }), { method: 'POST' })
	}

	// The badge and initials sit above the card's link, so a click on them follows it too
	const followLink = (e: React.MouseEvent) => {
		if (to !== undefined && e.target instanceof Element && !e.target.closest('a')) navigate(to)
	}

	const handleCardClick = () => {
		// A story still being created has number 0 until the server saves it, so it can't open yet
		if (!isDragging && story.number !== 0) {
			onExpand?.(isExpanded ? null : story.number)
		}
	}

	// Issue #10: Keyboard navigation
	const handleKeyDown = (e: React.KeyboardEvent) => {
		// Only handle if the event is on the card itself, not child inputs
		if (e.target !== e.currentTarget) return
		if (e.key === ' ' && pickUp) {
			if (!usedPointerLast()) pickUp(e)
			return
		}
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault()
			if (!e.repeat) handleCardClick()
		}
	}

	const isRelease = story.type === 'release'
	const startedById = useId()
	const blockedId = useId()
	const startedByAgent = story.state === 'started' && story.startedAt !== null && story.startedBy !== null
	// A card is a button, so a screen reader reads only its name and what describes it
	const describedBy = [
		blocked !== null && to === undefined && blockedId,
		startedByAgent && to === undefined && startedById,
		dragAttributes?.['aria-describedby'],
	]
		.filter(Boolean)
		.join(' ')

	return (
		<div
			ref={isDragOverlay ? undefined : setCardRef}
			data-card={story.number}
			data-stop={isDragOverlay || to !== undefined ? undefined : story.id}
			style={style}
			className={cn(
				'@container group relative border-b select-none transition-colors duration-150 touch-manipulation',
				// Clear of the sticky heading when the keyboard scrolls to it
				'scroll-mt-9',
				// Blue and solid only where a key would act. The focus without that, as after a click and a stray key, is grey and dashed
				isAimed
					? 'outline-2 -outline-offset-2 outline-blue-400'
					: [
							'data-ringed:outline-2 data-ringed:-outline-offset-2 data-ringed:outline-blue-400',
							'not-data-ringed:focus-visible:outline not-data-ringed:focus-visible:-outline-offset-1 not-data-ringed:focus-visible:outline-dashed not-data-ringed:focus-visible:outline-slate-400',
						],
				// Default styling for non-release stories
				!isRelease && 'border-slate-700/50 bg-slate-800/80 hover:bg-slate-700/80',
				isRelease && 'bg-blue-900/90 border-blue-700 border-l-4 text-blue-100',
				// Selection state
				isSelected && !isRelease && 'bg-blue-900/30 border-l-2 border-l-blue-400',
				isSelected && isRelease && 'ring-2 ring-white/50',
				// Other states
				isDragging && 'invisible',
				isDragOverlay && 'shadow-2xl ring-2 ring-blue-400',
			)}
			aria-roledescription={dragAttributes?.['aria-roledescription']}
			aria-describedby={describedBy || undefined}
			aria-pressed={dragAttributes?.['aria-pressed']}
			onClick={to === undefined ? handleCardClick : followLink}
			onKeyDown={to === undefined ? handleKeyDown : undefined}
			onPointerEnter={loadDescription}
			onFocus={loadDescription}
			tabIndex={to === undefined ? 0 : undefined}
			role={to === undefined ? 'button' : undefined}
			aria-label={to === undefined ? `Story: ${story.title}` : undefined}
		>
			{/* Drag handle - only this area initiates a pointer drag */}
			<div
				{...pointerListeners}
				// On a phone, buttons that would squeeze the title drop to a line of their own
				className={cn(
					'flex flex-wrap items-start gap-2 px-3 py-2',
					canDrag ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
				)}
			>
				{/* Story type icon */}
				<div className={cn('mt-0.5 shrink-0', isRelease ? 'text-blue-100' : config.color, isQuiet && 'opacity-75')}>
					<Icon className='h-3.5 w-3.5' />
				</div>

				{/* Points badge - spacer kept for releases to align titles */}
				<div
					className={cn(
						'mt-0.5 shrink-0 w-4 h-4 rounded-sm text-[10px] font-bold flex items-center justify-center',
						!isRelease && story.points !== null && 'bg-slate-700 text-slate-300',
						!isRelease && isQuiet && 'text-slate-400',
					)}
				>
					{!isRelease && story.points}
				</div>

				{/* Story content */}
				<div className='flex-1 min-w-36'>
					{isExpanded && !isDragOverlay && !readOnly ? (
						<TitleField story={story} className={isRelease ? 'text-blue-100' : 'text-slate-200'} />
					) : (
						<div
							className={cn(
								'text-xs leading-normal px-1 pt-0.5 pb-1 border border-transparent break-words',
								isRelease ? 'font-semibold text-blue-100' : isQuiet ? 'text-slate-400' : 'text-slate-200',
							)}
						>
							{to === undefined ? (
								story.title
							) : (
								// The link covers the whole card
								<Link
									to={to}
									className='after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-blue-400'
								>
									{story.title}
								</Link>
							)}
						</div>
					)}
					{isRelease && <ReleaseDates projected={projectedDate} deadline={story.deadline} />}
					{(story.labels.length > 0 || story.commentCount > 0 || story.tasks || blocked !== null) && (
						<div className='flex flex-wrap items-center gap-1 mt-1'>
							{blocked !== null && (
								<BlockedMark id={blockedId} text={blocked} by={blockedBy(blocking).join(', ')} isOpen={isExpanded} />
							)}
							{story.labels.map(label => (
								<span
									key={label.id}
									className={cn('text-xs px-1.5 py-0.5 rounded wrap-anywhere', isRelease ? 'bg-white/20' : '')}
									style={isRelease ? { color: 'inherit' } : labelChip(label.color, 0.2, isQuiet)}
								>
									<EpicMark labelId={label.id} />
									{label.name}
								</span>
							))}
							{story.commentCount > 0 && (
								<span className='inline-flex items-center gap-0.5 text-[10px] text-slate-500 ml-1'>
									<MessageSquare className='h-3 w-3' />
									{story.commentCount}
								</span>
							)}
							{story.tasks && (
								<span
									className={cn(
										'inline-flex items-center gap-0.5 text-[10px] ml-1 tabular-nums',
										story.tasks.done === story.tasks.total ? 'text-emerald-500' : 'text-slate-500',
									)}
									aria-label={`${story.tasks.done} of ${story.tasks.total} tasks done`}
								>
									<ListChecks className='h-3 w-3' />
									{story.tasks.done}/{story.tasks.total}
								</span>
							)}
						</div>
					)}
					{story.state === 'started' && story.startedAt && story.startedBy && (
						<StartedBy
							id={startedById}
							startedAt={story.startedAt}
							agent={story.startedBy}
							person={story.startedByPerson}
							email={story.startedByEmail}
							isOpen={isExpanded}
						/>
					)}
				</div>

				{/* State buttons */}
				{readOnly ? (
					<div className='relative ml-auto flex items-center gap-1 shrink-0'>
						{proofUrl && <ProofLink url={proofUrl} />}
						<OwnerStack owners={owners} meId={meId} />
						{to === undefined && <ReadOnlyState state={story.state} />}
					</div>
				) : (
					<div className='ml-auto flex items-center gap-1 shrink-0' onClick={e => e.stopPropagation()}>
						{proofUrl && !rejecting && <ProofLink url={proofUrl} />}
						{!rejecting && <OwnerStack owners={owners} meId={meId} />}
						{story.state === 'closed' && (
							<>
								<ReadOnlyState state={story.state} />
								<button
									type='button'
									aria-disabled={busy}
									onClick={() => {
										if (busy || submittingRef.current) return
										submittingRef.current = true
										void fetcher.submit(jsonToFormData({ type: 'reopen', storyId: story.id }), { method: 'POST' })
									}}
									className='ml-1 rounded bg-slate-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 aria-disabled:pointer-events-none aria-disabled:opacity-50'
								>
									{busy ? 'Reopening...' : 'Reopen'}
								</button>
							</>
						)}
						{rejecting ? null : story.state === 'delivered' ? (
							<>
								<button
									onClick={() => {
										if (confirmAcceptBlocked(blocking)) handleStateTransition('accept')
									}}
									disabled={busy}
									data-key='Shift+a'
									className='px-3 py-1.5 text-xs font-medium rounded bg-accept hover:bg-accept-hover text-white transition-colors'
									aria-label='Accept story'
								>
									Accept
								</button>
								<button
									onClick={() => setRejecting(true)}
									disabled={busy}
									data-key='r'
									className='px-3 py-1.5 text-xs font-medium rounded bg-red-600 hover:bg-red-500 text-white transition-colors'
									aria-label='Reject story'
								>
									Reject
								</button>
							</>
						) : needsEstimate(story, estimateBugsAndChores) ? (
							<EstimateButtons storyId={story.id} />
						) : stateButton ? (
							<button
								onClick={() => handleStateTransition(stateButton.action)}
								disabled={busy}
								data-key={stateButton.key}
								className={cn(
									'px-3 py-1.5 text-xs font-medium rounded transition-colors',
									stateButton.variant === 'start' && 'bg-slate-600 hover:bg-slate-500 text-white',
									stateButton.variant === 'finish' && 'bg-blue-600 hover:bg-blue-500 text-white',
									stateButton.variant === 'deliver' && 'bg-deliver hover:bg-deliver-hover text-white',
									stateButton.variant === 'restart' && 'bg-red-600 hover:bg-red-500 text-white',
								)}
								aria-label={`${stateButton.label} story`}
							>
								{stateButton.label}
							</button>
						) : null}
						{/* Last button on every icebox card, so planning several is one spot on screen */}
						{onPlan && story.state === 'unscheduled' && (
							<button
								type='button'
								data-plan
								data-key='p'
								onClick={() => onPlan(story)}
								// Not until the server has the new story
								disabled={busy || story.number === 0}
								className='rounded border border-slate-500 px-3 py-[5px] text-xs font-medium whitespace-nowrap text-slate-100 transition-colors hover:border-slate-300 hover:bg-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400'
								title='Move to the top of the backlog'
							>
								To backlog
							</button>
						)}

						{/* Checkbox for selection - Issue #15: Use onChange instead of onClick with readOnly */}
						{story.state !== 'closed' && (
							<input
								type='checkbox'
								checked={isSelected}
								onChange={() => {
									onSelect?.(story.id, true)
								}}
								onClick={e => e.stopPropagation()}
								className='ml-1 h-3.5 w-3.5 rounded border-slate-600 bg-slate-700 text-blue-500 focus:ring-blue-500 focus:ring-offset-0'
								aria-label='Select story'
							/>
						)}
					</div>
				)}
			</div>

			{rejecting && story.state === 'delivered' && !readOnly && (
				<RejectReason
					// The box goes, so the keyboard is back on the card
					onReject={reason => {
						focusCard(cardRef.current)
						setRejecting(false)
						handleStateTransition('reject', reason)
					}}
					onCancel={() => {
						focusCard(cardRef.current)
						setRejecting(false)
					}}
				/>
			)}

			{/* Expandable details section */}
			{isExpanded && !isDragOverlay && (
				<div onClick={e => e.stopPropagation()}>
					{readOnly ? (
						<ReadOnlyStoryDetails story={story} onClose={() => onExpand?.(null)} />
					) : (
						<ExpandedStoryDetails story={story} blocked={blocking} allLabels={allLabels ?? []} onClose={() => onExpand?.(null)} />
					)}
				</div>
			)}
		</div>
	)
}
