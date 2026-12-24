import { Check, OctagonX, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useFetcher, useFetchers, useSubmit } from 'react-router'
import { cn } from '~/lib/utils'
import { acceptQuestion, allBlockers, isBlocked, storyName, type Blockable, type StoryBlocker } from '~/utils/blockers'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { isSettled } from '~/utils/story-position'
import { applyBlockerOps, blockerIdOf, blockerOpKey, isBlockerOpKey, parseBlockerOp, type BlockerOp } from './blocker-ops'
import { BlockerPicker, pickerKey } from './BlockerPicker'
import { useBoardStories } from './BoardAccess'
import { stateLook } from './constants'
import { wasFocused } from './open-fields'
import type { Story } from './types'

type Change = BlockerOp | { type: 'setBlocked'; storyId: string; reason: string | null; versions?: readonly string[] }

/** Shown until a board newer than the one it was made on is drawn */
interface Save {
	change: Change
	over: object
	done: boolean
}
const UNSENT_MS = 1000

const hasError = (data: unknown) => typeof data === 'object' && data !== null && 'error' in data

/** What blocks a story, with changes still being saved. One per card, which hands it to the open story. */
export function useBlocked(story: Pick<Story, 'id' | 'blockedReason' | 'blockers' | 'closedBlockers'>) {
	const { open } = useBoardStories()
	const submit = useSubmit()
	const noteKey = `blocked-${story.id}`
	const noteFetcher = useFetcher({ key: noteKey })
	const inFlight = useFetchers().flatMap(f => {
		if (!f.formData || !isBlockerOpKey(f.key, story.id)) return []
		return parseBlockerOp(formDataToJson(f.formData)) ?? []
	})
	// A finished save leaves the fetchers before its reloaded board is drawn, which would blink the change away
	const [saves, setSaves] = useState<Save[]>([])
	const sent = saves.map(s => s.change)
	useEffect(() => {
		if (saves.some(s => s.done && s.over !== story)) setSaves(prev => prev.filter(s => !s.done || s.over === story))
	}, [saves, story])
	const sentOps = sent.filter(change => change.type !== 'setBlocked')
	const pending = [...inFlight.filter(op => !sentOps.some(s => blockerOpKey(s) === blockerOpKey(op))), ...sentOps]
	const isSaving = (id: string) => pending.some(op => blockerIdOf(op) === id)
	const save = (change: Change) => {
		setSaves(prev => [...prev, { change, over: story, done: false }])
		void submit(jsonToFormData(change), {
			method: 'POST',
			navigate: false,
			fetcherKey: change.type === 'setBlocked' ? noteKey : blockerOpKey(change),
		}).finally(() => {
			setSaves(prev => prev.map(s => (s.change === change ? { ...s, done: true } : s)))
			// A save that never reached the server brings no new board
			setTimeout(() => setSaves(prev => prev.filter(s => s.change !== change)), UNSENT_MS)
		})
	}
	const saveOp = (op: BlockerOp) => {
		// A second click on the same story waits, or the server could run the two out of order
		if (!isSaving(blockerIdOf(op))) save(op)
	}
	// Refused, it is only a draft again: shown as the note until the board reloads, it would hide that draft from the picker
	const isRefused = noteFetcher.state === 'loading' && hasError(noteFetcher.data)
	useEffect(() => {
		if (isRefused) setSaves(prev => prev.filter(s => s.change.type !== 'setBlocked'))
	}, [isRefused])
	const sentNote = isRefused ? story.blockedReason : sent.filter(change => change.type === 'setBlocked').at(-1)?.reason
	const note = sentNote === undefined && noteFetcher.formData ? formDataToJson(noteFetcher.formData).reason : sentNote
	return {
		/** The note the board last heard, without one still being saved */
		savedNote: story.blockedReason,
		blockedReason: typeof note === 'string' || note === null ? note : story.blockedReason,
		blockers: applyBlockerOps(allBlockers(story), open, pending),
		isSaving,
		/** With the versions this one was typed over, the server refuses to replace anyone else's */
		setNote: (reason: string | null, versions?: readonly string[]) =>
			save({ type: 'setBlocked', storyId: story.id, reason, versions }),
		/** A refusal is toasted by the board */
		add: (id: string) => saveOp({ type: 'addBlocker', storyId: story.id, blocker: id }),
		remove: (id: string) => saveOp({ type: 'removeBlocker', storyId: story.id, blockerId: id }),
	}
}

/** Accepting a blocked story asks first. True means go ahead. */
export function confirmAcceptBlocked(story: Blockable): boolean {
	const question = acceptQuestion(story)
	return question === null || confirm(question)
}

/** The red mark on a card. What blocks it shows on hover, and beside the mark while the card has the keyboard's focus. */
export function BlockedMark({ id, text, by, isOpen }: { id: string; text: string; by: string; isOpen?: boolean }) {
	return (
		// Above the card's link, so the text shows on hover
		<span className='relative inline-flex max-w-full items-start gap-1.5'>
			<span id={id} className='sr-only'>
				{text}.
			</span>
			<span
				className='inline-flex shrink-0 items-center gap-1 rounded-sm bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold text-white'
				title={text}
				aria-hidden
			>
				<OctagonX className='h-3 w-3' />
				Blocked
			</span>
			{!isOpen && (
				<span
					className='hidden min-w-0 text-[11px] leading-[19px] text-red-200 wrap-anywhere group-focus-visible:line-clamp-2 group-has-[a:focus-visible]:line-clamp-2'
					aria-hidden
				>
					{by}
				</span>
			)}
		</span>
	)
}

const iconButton =
	'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-300 transition-colors hover:bg-slate-600/60 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-300 disabled:opacity-50'

function RemoveButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
	return (
		<button type='button' data-remove onClick={onClick} disabled={disabled} className={iconButton} aria-label={label}>
			<X className='h-3.5 w-3.5' aria-hidden />
		</button>
	)
}

function StoryRow({ story, isSaving, onRemove }: { story: StoryBlocker; isSaving?: boolean; onRemove?: () => void }) {
	const { openStory } = useBoardStories()
	const { label, textClass } = stateLook(story.state)
	const isDone = isSettled(story.state)
	return (
		<li className='flex items-start gap-2 text-xs leading-5'>
			<Link
				to={`?story=${story.number}`}
				onClick={e => {
					if (!openStory || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
					e.preventDefault()
					openStory(story)
				}}
				title={story.title}
				className={cn(
					'group/link my-1 line-clamp-2 min-w-0 flex-1 rounded wrap-anywhere focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-300',
					isDone ? 'text-slate-400' : 'text-slate-100',
				)}
			>
				<span className={cn('whitespace-nowrap', !isDone && 'text-slate-300')}>{storyName(story.number)}</span>{' '}
				<span className='underline-offset-2 group-hover/link:underline'>{story.title}</span>
			</Link>
			<span className={cn('my-1 inline-flex shrink-0 items-center gap-1', textClass)}>
				{story.state === 'accepted' && <Check className='h-3 w-3' aria-hidden />}
				{label}
			</span>
			{onRemove && <RemoveButton label={`Remove blocker ${storyName(story.number)}`} onClick={onRemove} disabled={isSaving} />}
		</li>
	)
}

const FOLDED = 5

/** A long list folds to its first few, the ones still open before the accepted and closed. */
function StoryRows({ stories, row }: { stories: readonly StoryBlocker[]; row: (story: StoryBlocker) => ReactNode }) {
	const [showAll, setShowAll] = useState(false)
	const folds = stories.length > FOLDED + 1
	const first = [...stories].sort((a, b) => Number(isSettled(a.state)) - Number(isSettled(b.state))).slice(0, FOLDED)
	const shown = folds && !showAll ? stories.filter(s => first.includes(s)) : stories
	return (
		<>
			{shown.map(row)}
			{folds && (
				<li>
					<button
						type='button'
						onClick={() => setShowAll(!showAll)}
						aria-expanded={showAll}
						className='my-1 rounded text-xs leading-5 text-slate-300 underline-offset-2 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-300'
					>
						{showAll ? 'Show fewer' : `${stories.length - FOLDED} more`}
					</button>
				</li>
			)}
		</>
	)
}

/** Red while something blocks the story; once every blocker is accepted or closed it stays where it was, and says so. */
function Panel({
	blocked,
	isDone,
	action,
	children,
	picker,
}: {
	blocked: boolean
	isDone: boolean
	action?: ReactNode
	children: ReactNode
	picker?: ReactNode
}) {
	return (
		<div
			role='group'
			aria-label='Blocked by'
			// relative: the picker hangs off the row
			className={cn(
				'relative border-b border-l-2 py-1.5 pl-2.5 pr-3 transition-colors duration-300 motion-reduce:transition-none @md:flex @md:items-start @md:gap-2',
				blocked ? 'border-b-red-900/60 border-l-red-500 bg-red-950/40' : 'border-b-slate-700 border-l-transparent',
			)}
		>
			<div className='flex h-7 shrink-0 items-center gap-1.5 @md:w-32'>
				{isDone ? (
					<Check className='h-4 w-4 shrink-0 text-emerald-300' aria-hidden />
				) : (
					<OctagonX className='h-4 w-4 shrink-0 text-red-400' aria-hidden />
				)}
				<span role='status' className={cn('text-xs font-semibold', isDone ? 'text-emerald-300' : 'text-red-300')}>
					{isDone ? 'Unblocked' : 'Blocked by'}
				</span>
				{action}
			</div>
			{children}
			{picker}
		</div>
	)
}

/** For viewers and the public: what blocks it now, and nothing to press but the links. */
export function BlockedPanel({ note, blockers }: { note: string | null; blockers: readonly StoryBlocker[] }) {
	if (note === null && blockers.length === 0) return null
	return (
		<Panel blocked isDone={false}>
			<ul className='min-w-0 flex-1'>
				{note !== null && <li className='py-1 text-xs leading-5 text-slate-100 wrap-anywhere'>{note}</li>}
				<StoryRows stories={blockers} row={b => <StoryRow key={b.id} story={b} />} />
			</ul>
		</Panel>
	)
}

/** What the picker is open for; null when it is closed. */
export type BlockedPicking = 'add' | 'note' | null

/** What the picker was open for when a live update moved its card; null when it wasn't. */
export const keptPicking = (storyId: string): BlockedPicking =>
	wasFocused(pickerKey(storyId, false)) ? 'add' : wasFocused(pickerKey(storyId, true)) ? 'note' : null

export function BlockedField({
	story,
	blocked,
	picking,
	onPicking,
}: {
	story: Story
	blocked: ReturnType<typeof useBlocked>
	picking: BlockedPicking
	onPicking: (picking: BlockedPicking) => void
}) {
	const { blockedReason: note, blockers } = blocked
	const addRef = useRef<HTMLButtonElement>(null)
	const listRef = useRef<HTMLUListElement>(null)
	const isNow = isBlocked(blocked)

	const close = () => {
		addRef.current?.focus({ preventScroll: true })
		onPicking(null)
	}
	// The row goes with its button, so the focus moves to the next one first
	const removing = (remove: () => void) => () => {
		const buttons = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-remove]:not(:disabled)') ?? [])]
		const at = buttons.findIndex(b => b === document.activeElement)
		const next = at < 0 ? undefined : (buttons[at + 1] ?? buttons[at - 1])
		;(next ?? addRef.current)?.focus({ preventScroll: true })
		remove()
	}

	return (
		<Panel
			blocked={isNow}
			isDone={!isNow && blockers.length > 0}
			action={
				<button
					ref={addRef}
					type='button'
					onClick={() => onPicking('add')}
					className='inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-dashed border-slate-500 text-slate-300 transition-colors hover:border-slate-300 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-300'
					aria-label='Add blocker'
					aria-expanded={picking !== null}
				>
					<Plus className='h-3.5 w-3.5' aria-hidden />
				</button>
			}
			picker={
				picking !== null && (
					<BlockerPicker
						key={picking}
						storyId={story.id}
						blockers={blockers}
						note={note}
						savedNote={blocked.savedNote}
						editingNote={picking === 'note'}
						onToggle={({ id }, isPicked) => {
							if (isPicked) blocked.remove(id)
							else blocked.add(id)
							close()
						}}
						onNote={(text, versions) => {
							blocked.setNote(text === '' ? null : text, versions)
							close()
						}}
						onClose={byKey => (byKey ? close() : onPicking(null))}
					/>
				)
			}
		>
			<ul ref={listRef} className='min-w-0 flex-1'>
				{note !== null && (
					<li className='flex items-start gap-2 text-xs leading-5'>
						<button
							type='button'
							onClick={() => onPicking('note')}
							className='my-1 min-w-0 flex-1 rounded text-left text-slate-100 wrap-anywhere hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-300'
							title='Edit note'
						>
							{note}
						</button>
						<RemoveButton label='Remove note' onClick={removing(() => blocked.setNote(null))} />
					</li>
				)}
				<StoryRows
					stories={blockers}
					row={b => (
						<StoryRow key={b.id} story={b} isSaving={blocked.isSaving(b.id)} onRemove={removing(() => blocked.remove(b.id))} />
					)}
				/>
			</ul>
		</Panel>
	)
}

/** The other direction: the open stories waiting for this one. */
export function BlocksField({ storyId }: { storyId: string }) {
	const { open } = useBoardStories()
	const waiting = open.filter(s => allBlockers(s).some(b => b.id === storyId))
	if (waiting.length === 0) return null
	return (
		<div className='border-t border-slate-700 px-3 py-1.5 @md:flex @md:items-start @md:gap-2'>
			<span className='block w-32 shrink-0 py-1.5 text-xs uppercase tracking-wide text-slate-400'>Blocks</span>
			<ul className='min-w-0 flex-1' aria-label='Blocks'>
				<StoryRows stories={waiting} row={s => <StoryRow key={s.id} story={s} />} />
			</ul>
		</div>
	)
}
