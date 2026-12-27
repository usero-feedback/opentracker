import {
	closestCenter,
	DndContext,
	KeyboardSensor,
	PointerSensor,
	TouchSensor,
	useSensor,
	useSensors,
	type DragCancelEvent,
	type DragEndEvent,
	type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronDown, GripVertical, Pencil, Trash2 } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useFetcher } from 'react-router'
import { Markdown } from '~/components/ui/markdown'
import { Textarea } from '~/components/ui/textarea'
import { cn } from '~/lib/utils'
import { labelText } from '~/utils/label-colors'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import {
	EPIC_DESCRIPTION_MAX,
	EPIC_NAME_MAX,
	moveToRank,
	progressShares,
	totalOf,
	type EpicProgress,
	type EpicSummary,
} from '~/utils/epics'
import { formatProjectedDate, type EpicProjection } from '~/utils/iteration-planning'
import { LIST_WINDOW } from '~/utils/list-window'
import { useBoardViewer } from './BoardAccess'
import { storyAnnouncements } from './dnd-announcements'
import { refocusMoved, useKeyboardDragCancel } from './keyboard-drag'
import { EpicIcon } from './EpicMark'
import { SaveMark } from './SaveMark'
import { ShowMore } from './ShowMore'
import type { Story } from './types'

const iconButton =
	'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-slate-500 transition-colors hover:bg-slate-700 hover:text-slate-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400 data-ringed:ring-1 data-ringed:ring-slate-400'

const epicInstructions = {
	draggable: 'To move an epic, press space or enter. Use the arrow keys to move it, space or enter to drop it, escape to cancel.',
}

function saved(data: unknown): boolean {
	return typeof data === 'object' && data !== null && 'success' in data
}

/** A name or description that saves on its own fetcher; a refused save puts the saved value back. */
function useEpicField(epicId: string, field: 'name' | 'description', current: string) {
	const fetcher = useFetcher({ key: `epic-${field}-${epicId}` })
	const [draft, setDraft] = useState<string | null>(null)
	// Read by the blur that follows Enter or Esc in the same tick
	const draftRef = useRef<string | null>(null)
	const edit = (value: string | null) => {
		draftRef.current = value
		setDraft(value)
	}
	const pending = fetcher.formData ? formDataToJson(fetcher.formData)[field] : undefined
	const value = draft ?? (typeof pending === 'string' ? pending : current)
	return {
		value,
		edit,
		revert: () => edit(null),
		commit: () => {
			const next = draftRef.current?.trim()
			edit(null)
			if (next === undefined || next === current || (field === 'name' && next === '')) return
			fetcher.submit(jsonToFormData({ type: 'updateEpic', epicId, [field]: next }), { method: 'POST' })
		},
		status: fetcher.state !== 'idle' ? ('saving' as const) : saved(fetcher.data) ? ('saved' as const) : ('idle' as const),
	}
}

function NameField({ epic }: { epic: EpicSummary }) {
	const name = useEpicField(epic.id, 'name', epic.name)
	return (
		<div className='relative min-w-0'>
			<input
				value={name.value}
				onChange={e => name.edit(e.target.value)}
				onBlur={name.commit}
				onKeyDown={e => {
					if (e.key !== 'Enter' && e.key !== 'Escape') return
					e.preventDefault()
					if (e.key === 'Escape') name.revert()
					e.currentTarget.blur()
				}}
				onClick={e => e.stopPropagation()}
				maxLength={EPIC_NAME_MAX}
				aria-label='Epic name'
				// Negative margins cancel the border and padding, so opening an epic doesn't shift its name
				className='-mx-[5px] -my-px block w-full rounded border border-transparent bg-transparent px-1 text-sm font-medium text-slate-100 hover:border-slate-600 focus:border-blue-400 focus:outline-none'
			/>
			<SaveMark status={name.status} error={null} field='Name' className='pointer-events-none absolute right-1 top-0.5' />
		</div>
	)
}

function ProgressBar({ progress }: { progress: EpicProgress }) {
	const { accepted, inProgress } = progressShares(progress)
	const segment = 'h-full transition-[width] duration-500 ease-out motion-reduce:transition-none'
	return (
		<div aria-hidden data-testid='epic-bar' className='flex h-2 w-full overflow-hidden rounded-full bg-slate-600/60'>
			<div data-testid='epic-bar-accepted' className={cn(segment, 'bg-emerald-500')} style={{ width: `${accepted * 100}%` }} />
			<div
				data-testid='epic-bar-in-progress'
				className={cn(segment, 'bg-blue-400/20')}
				style={{ width: `${inProgress * 100}%` }}
			/>
		</div>
	)
}

/** "3 of 9 stories done, 2 in progress, 1 unestimated"; a narrow row breaks only between the counts. */
function ProgressText({ stories, unestimated }: EpicProgress) {
	const total = totalOf(stories)
	if (total === 0) return 'No stories'
	const parts = [`${stories.accepted} of ${total} ${total === 1 ? 'story' : 'stories'} done`]
	if (stories.inProgress > 0) parts.push(`${stories.inProgress} in progress`)
	if (unestimated > 0) parts.push(`${unestimated} unestimated`)
	return parts.map((part, i) => (
		<Fragment key={part}>
			<span className='whitespace-nowrap'>{i < parts.length - 1 ? `${part},` : part}</span>{' '}
		</Fragment>
	))
}

/** "24 Jan +2 in Icebox" */
function Projection({ date, icebox }: EpicProjection) {
	return (
		<>
			{date && (
				<span title='Projected finish' className='whitespace-nowrap text-slate-300'>
					{formatProjectedDate(date)}
				</span>
			)}{' '}
			{icebox > 0 && (
				<span className='whitespace-nowrap'>
					{date && '+'}
					{icebox} in Icebox
				</span>
			)}
		</>
	)
}

const markdownClass = 'text-xs [&>:first-child]:mt-0 [&>:last-child]:mb-0'

function Description({ epic, onDelete }: { epic: EpicSummary; onDelete: () => void }) {
	const { readOnly } = useBoardViewer()
	const description = useEpicField(epic.id, 'description', epic.description ?? '')
	const [editing, setEditing] = useState(false)
	if (readOnly) {
		return epic.description ? (
			<div className='px-3 py-3'>
				<Markdown gfm className={markdownClass}>
					{epic.description}
				</Markdown>
			</div>
		) : null
	}
	return (
		<div className='flex items-start gap-1 py-2 pl-3 pr-2'>
			<div className='min-w-0 flex-1 py-1'>
				{editing ? (
					<Textarea
						autoFocus
						value={description.value}
						onChange={e => description.edit(e.target.value)}
						onBlur={() => {
							description.commit()
							setEditing(false)
						}}
						onKeyDown={e => {
							const save = (e.metaKey || e.ctrlKey) && e.key === 'Enter'
							if (!save && e.key !== 'Escape') return
							e.preventDefault()
							if (!save) description.revert()
							e.currentTarget.blur()
						}}
						maxLength={EPIC_DESCRIPTION_MAX}
						rows={4}
						aria-label='Epic description'
						className='border-slate-700 bg-slate-800 md:text-xs'
					/>
				) : description.value ? (
					<Markdown gfm className={markdownClass}>
						{description.value}
					</Markdown>
				) : (
					<button
						type='button'
						onClick={() => setEditing(true)}
						className='py-0.5 text-xs text-slate-400 hover:text-slate-200 focus-visible:outline-none focus-visible:underline'
					>
						Add a description
					</button>
				)}
			</div>
			<SaveMark status={description.status} error={null} field='Description' className='mt-2' />
			{description.value && !editing && (
				<button type='button' onClick={() => setEditing(true)} className={iconButton} aria-label='Edit epic description'>
					<Pencil className='h-3.5 w-3.5' />
				</button>
			)}
			<button
				type='button'
				onClick={onDelete}
				className={cn(iconButton, 'hover:text-red-400')}
				aria-label='Delete epic'
				title='Delete epic'
			>
				<Trash2 className='h-3.5 w-3.5' />
			</button>
		</div>
	)
}

interface StoryGroup {
	label: string
	count: number
	stories: Story[]
	loading: boolean
}

function Group({ group, renderStory }: { group: StoryGroup; renderStory: (story: Story) => ReactNode }) {
	const [limit, setLimit] = useState(LIST_WINDOW)
	if (group.count === 0) return null
	return (
		<section aria-label={group.label} aria-busy={group.loading} className={cn(group.loading && 'animate-pulse')}>
			<div className='flex items-center gap-2 border-y border-slate-700/50 bg-slate-900 px-3 py-1.5 text-xs'>
				<span className='font-semibold text-slate-300'>{group.label}</span>
				<span className='tabular-nums text-slate-500'>{group.count}</span>
			</div>
			{group.stories.slice(0, limit).map(renderStory)}
			<ShowMore hidden={group.stories.length - limit} onShowMore={() => setLimit(n => n + LIST_WINDOW)} />
		</section>
	)
}

interface EpicRowProps {
	epic: EpicSummary
	/** None once every story is accepted, or with no stories */
	projection: EpicProjection | undefined
	isOpen: boolean
	onOpen: (epicId: string | null) => void
	groups: StoryGroup[]
	renderStory: (story: Story) => ReactNode
}

function EpicRow({ epic, projection, isOpen, onOpen, groups, renderStory }: EpicRowProps) {
	const { readOnly } = useBoardViewer()
	const deleteFetcher = useFetcher()
	const { progress } = epic
	const points = totalOf(progress.points)
	const complete = progress.stories.accepted > 0 && progress.stories.accepted === totalOf(progress.stories)
	const canDrag = !readOnly && !isOpen
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: epic.id,
		// An open epic stays put, but others still move past it
		disabled: { draggable: !canDrag, droppable: readOnly },
	})

	if (deleteFetcher.state !== 'idle') return null

	const handleDelete = () => {
		if (!confirm(`Delete the epic "${epic.name}"? Its label and stories stay.`)) return
		onOpen(null)
		deleteFetcher.submit(jsonToFormData({ type: 'deleteEpic', epicId: epic.id }), { method: 'POST' })
	}

	return (
		<li
			ref={setNodeRef}
			data-testid='epic'
			aria-label={epic.name}
			style={{ transform: CSS.Translate.toString(transform && { ...transform, x: 0 }), transition }}
			className={cn(
				'relative border-b border-slate-700/60 bg-slate-800/80',
				isDragging && 'z-20 bg-slate-800 shadow-2xl ring-2 ring-inset ring-blue-400',
			)}
		>
			<div
				{...listeners}
				onClick={() => onOpen(isOpen ? null : epic.id)}
				className={cn(
					'group flex touch-manipulation select-none items-center gap-2 py-2.5 pl-3 pr-2 transition-colors hover:bg-slate-700/60',
					canDrag ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
				)}
			>
				{!readOnly && (
					<button
						ref={setActivatorNodeRef}
						type='button'
						{...attributes}
						onClick={e => e.stopPropagation()}
						aria-label={`Move ${epic.name}`}
						data-epic-handle={epic.id}
						className={cn(
							'-ml-1.5 shrink-0 rounded text-slate-500 group-hover:text-slate-300 focus-visible:text-slate-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400',
							!canDrag && 'invisible',
						)}
					>
						<GripVertical className='h-4 w-4' />
					</button>
				)}
				<div className='grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 lg:grid-cols-[minmax(0,1fr)_minmax(8rem,18rem)_10rem] lg:gap-x-5 lg:gap-y-0.5'>
					<div className='flex min-w-0 items-center gap-2'>
						<EpicIcon aria-hidden className='h-4 w-4 shrink-0' style={{ color: labelText(epic.color) }} />
						<div className='min-w-0 flex-1'>
							{isOpen && !readOnly ? (
								<NameField epic={epic} />
							) : (
								<h3 className='break-words text-sm font-medium text-slate-100'>{epic.name}</h3>
							)}
						</div>
					</div>
					<span
						className={cn(
							'text-right text-xs tabular-nums lg:col-start-3 lg:row-start-1',
							!projection && 'lg:row-span-2',
							complete ? 'text-emerald-400' : 'text-slate-300',
						)}
					>
						{points > 0 && `${progress.points.accepted} of ${points} pts`}
					</span>
					<div className='col-span-2 lg:col-span-1 lg:col-start-2 lg:row-span-2 lg:row-start-1'>
						<ProgressBar progress={progress} />
					</div>
					{/* Below lg the date drops under the counts when both don't fit */}
					<div className='col-span-2 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-400 lg:contents'>
						<p className='lg:col-start-1 lg:row-start-2 lg:pl-6'>
							<ProgressText {...progress} />
						</p>
						{projection && (
							<p data-testid='epic-date' className='ml-auto text-right lg:col-start-3 lg:row-start-2 lg:self-start'>
								<Projection {...projection} />
							</p>
						)}
					</div>
				</div>
				<button
					type='button'
					data-stop={`epic-${epic.id}`}
					aria-expanded={isOpen}
					aria-label={`${isOpen ? 'Close' : 'Open'} ${epic.name}`}
					onClick={e => {
						e.stopPropagation()
						onOpen(isOpen ? null : epic.id)
					}}
					className={iconButton}
				>
					<ChevronDown
						className={cn('h-4 w-4 transition-transform duration-200 motion-reduce:transition-none', isOpen && 'rotate-180')}
					/>
				</button>
			</div>

			{isOpen && (
				<div
					className='border-l-2 border-t border-t-slate-700/60 bg-slate-900/60'
					style={{ borderLeftColor: labelText(epic.color) }}
				>
					<Description epic={epic} onDelete={handleDelete} />
					{!readOnly && totalOf(progress.stories) === 0 && groups.every(g => g.count === 0) && (
						<p className='break-words px-3 pb-4 pt-1 text-xs text-slate-400'>
							Add the label <span style={{ color: labelText(epic.color) }}>{epic.name}</span> to a story to put it here.
						</p>
					)}
					{groups.map(group => (
						<Group key={group.label} group={group} renderStory={renderStory} />
					))}
				</div>
			)}
		</li>
	)
}

function NewEpic({ autoFocus }: { autoFocus: boolean }) {
	const fetcher = useFetcher({ key: 'create-epic' })
	const [name, setName] = useState('')
	const { state, data } = fetcher
	// A refused name stays in the box to fix
	useEffect(() => {
		if (state === 'idle' && saved(data)) setName('')
	}, [state, data])
	return (
		<form
			onSubmit={e => {
				e.preventDefault()
				if (!name.trim() || state !== 'idle') return
				fetcher.submit(jsonToFormData({ type: 'createEpic', name }), { method: 'POST' })
			}}
			className='flex max-w-lg flex-wrap gap-2 px-3 py-4'
		>
			<input
				value={name}
				onChange={e => setName(e.target.value)}
				placeholder='New epic'
				aria-label='New epic'
				autoFocus={autoFocus}
				maxLength={EPIC_NAME_MAX}
				className='h-10 min-w-0 flex-1 rounded-md border border-field bg-slate-900 px-3 text-base text-slate-100 placeholder:text-slate-400 transition-colors focus:border-slate-400 focus:outline-none md:text-sm'
			/>
			<button
				type='submit'
				disabled={!name.trim() || state !== 'idle'}
				className='h-10 shrink-0 rounded-md bg-slate-100 px-4 text-sm font-semibold text-slate-900 transition-colors hover:bg-white disabled:bg-slate-800 disabled:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950'
			>
				Add
			</button>
		</form>
	)
}

interface EpicsViewProps {
	epics: EpicSummary[]
	/** By label id */
	projections: ReadonlyMap<string, EpicProjection>
	openId: string | null
	onOpen: (epicId: string | null) => void
	/** The board's stories in board order; an epic shows the ones with its label */
	current: Story[]
	icebox: Story[]
	accepted: Story[]
	/** False until the open epic's older accepted stories arrive */
	acceptedLoaded: boolean
	renderStory: (story: Story) => ReactNode
	/** Live reloads wait while an epic is being dragged */
	onDragging: (dragging: boolean) => void
	/** The open story, once someone has closed it */
	closedStory: ReactNode
}

export function EpicsView({
	epics,
	projections,
	openId,
	onOpen,
	current,
	icebox,
	accepted,
	acceptedLoaded,
	renderStory,
	onDragging,
	closedStory,
}: EpicsViewProps) {
	const { readOnly } = useBoardViewer()
	const orderFetcher = useFetcher({ key: 'epic-order' })
	// Shows the drop at once; the server's order takes over when the save has landed
	const [move, setMove] = useState<{ id: string; rank: number } | null>(null)
	useEffect(() => {
		if (orderFetcher.state === 'idle') setMove(null)
	}, [orderFetcher.state])
	const shown = useMemo(() => (move ? moveToRank(epics, move.id, move.rank) : epics), [epics, move])

	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
		useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	)
	const announcements = useMemo(() => {
		const names = new Map(epics.map(e => [e.id, { title: e.name }]))
		return storyAnnouncements(id => names.get(id))
	}, [epics])

	const [movingByKeyboard, setMovingByKeyboard] = useState(false)
	useKeyboardDragCancel(movingByKeyboard)
	const list = useRef<HTMLUListElement>(null)
	const handleDragStart = ({ activatorEvent }: DragStartEvent) => {
		setMovingByKeyboard(activatorEvent instanceof KeyboardEvent)
		onDragging(true)
	}
	const stopDragging = ({ active }: DragCancelEvent) => {
		onDragging(false)
		setMovingByKeyboard(false)
		// Reordering the rows can drop the focus from the handle
		if (movingByKeyboard) refocusMoved(() => list.current?.querySelector<HTMLElement>(`[data-epic-handle="${active.id}"]`))
	}

	const handleDragEnd = (event: DragEndEvent) => {
		stopDragging(event)
		const { active, over } = event
		if (!over || over.id === active.id) return
		const rank = shown.findIndex(e => e.id === over.id) + 1
		if (rank === 0) return
		const epicId = String(active.id)
		setMove({ id: epicId, rank })
		orderFetcher.submit(jsonToFormData({ type: 'updateEpic', epicId, rank }), { method: 'POST' })
	}

	const groupsOf = (epic: EpicSummary): StoryGroup[] => {
		const inEpic = (story: Story) => story.labels.some(l => l.id === epic.labelId)
		const group = (label: string, stories: Story[]) => ({ label, count: stories.length, stories, loading: false })
		const done = accepted.filter(inEpic)
		return [
			group('Current / Backlog', current.filter(inEpic)),
			group('Icebox', icebox.filter(inEpic)),
			{
				label: 'Done',
				count: acceptedLoaded ? done.length : Math.max(done.length, epic.progress.stories.accepted),
				stories: done,
				loading: !acceptedLoaded,
			},
		]
	}

	return (
		<div className='flex flex-1 flex-col overflow-hidden bg-slate-900/30'>
			<div className='flex items-center gap-2 border-b border-slate-700 bg-slate-900 px-3 py-2'>
				<h2 className='text-sm font-semibold text-slate-200'>Epics</h2>
				<span className='text-xs text-slate-500'>{epics.length}</span>
			</div>
			<div data-lane className='flex-1 overflow-y-auto'>
				{closedStory}
				<DndContext
					id='epics-dnd'
					sensors={sensors}
					collisionDetection={closestCenter}
					onDragStart={handleDragStart}
					onDragEnd={handleDragEnd}
					onDragCancel={stopDragging}
					accessibility={{ announcements, screenReaderInstructions: epicInstructions, restoreFocus: false }}
				>
					<SortableContext items={shown.map(e => e.id)} strategy={verticalListSortingStrategy}>
						<ul ref={list}>
							{shown.map(epic => (
								<EpicRow
									key={epic.id}
									epic={epic}
									projection={projections.get(epic.labelId)}
									isOpen={epic.id === openId}
									onOpen={onOpen}
									groups={epic.id === openId ? groupsOf(epic) : []}
									renderStory={renderStory}
								/>
							))}
						</ul>
					</SortableContext>
				</DndContext>
				{readOnly ? (
					epics.length === 0 && <p className='p-4 text-center text-sm text-slate-400'>No epics</p>
				) : (
					<NewEpic autoFocus={epics.length === 0} />
				)}
			</div>
		</div>
	)
}
