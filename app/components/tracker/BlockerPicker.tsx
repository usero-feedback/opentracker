import { Check, Plus, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '~/lib/utils'
import { BLOCKED_REASON_MAX } from '~/utils/blocked'
import { MAX_BLOCKERS, storyName, type StoryBlocker } from '~/utils/blockers'
import { clearDraft, isOvertaken, markSent, readDraft, writeDraft, type Draft } from '~/utils/story-drafts'
import { useBoardPeople, useBoardStories } from './BoardAccess'
import { blockerOptions, optionId, typedNumber, type BlockerOption } from './blocker-options'
import { storyStateConfig } from './constants'
import { DraftNote } from './DraftNote'
import { useKeptFocus } from './open-fields'

interface BlockerPickerProps {
	storyId: string
	blockers: readonly StoryBlocker[]
	/** The note as shown, one still being saved included */
	note: string | null
	/** The note the board last heard */
	savedNote: string | null
	/** Opens on the note's text, to change it */
	editingNote: boolean
	onToggle: (story: StoryBlocker, isPicked: boolean) => void
	/** '' removes the note; versions are the notes it was typed over */
	onNote: (text: string, versions: readonly string[]) => void
	/** byKey when Esc closed it, so the focus has somewhere to go back to */
	onClose: (byKey: boolean) => void
}

/** Names the picker's field, so a card that moves keeps it open with the cursor in place. */
export const pickerKey = (storyId: string, editingNote: boolean) => `${editingNote ? 'note' : 'blocker'}-${storyId}`

/** What was typed here before and never saved; null to start afresh. */
function useNoteDraft({
	storyId,
	note,
	savedNote,
	editingNote,
}: Pick<BlockerPickerProps, 'storyId' | 'note' | 'savedNote' | 'editingNote'>) {
	const userId = useBoardPeople().me?.userId ?? null
	const field = editingNote ? 'note' : 'blocker'
	const shown = note ?? ''
	const saved = savedNote ?? ''
	const [draft, setDraft] = useState<Draft | null>(() => {
		// With the note gone, its row can't open a change to it any more, so + does
		const kept = readDraft(storyId, field, userId) ?? (note === null ? readDraft(storyId, 'note', userId) : null)
		return kept !== null && kept.text.trim() !== shown ? kept : null
	})
	const forget = () => {
		setDraft(null)
		clearDraft(storyId, field, userId)
		if (note === null) clearDraft(storyId, 'note', userId)
	}
	const keep = (next: Draft) => {
		setDraft(next)
		if (note === null) clearDraft(storyId, 'note', userId)
		writeDraft(storyId, field, userId, next)
	}
	const text = draft?.text ?? (editingNote ? shown : '')
	return {
		text,
		type: (next: string) => {
			// A note still being saved may fail, and what it replaces is no one else's change
			const start = draft ?? { text: next, base: shown, sent: saved === shown ? [] : [saved], since: '', held: false }
			const changed = { ...start, text: next }
			if (editingNote ? next === start.base && start.sent.length === 0 : next.trim() === '') forget()
			else keep(changed)
		},
		forget,
		/** Someone else changed the note since the typing started */
		overtaken: draft !== null && (editingNote || typedNumber(text) === null) && isOvertaken('note', draft, saved),
		/** The versions to send with it; null when there is nothing to save. The draft stays until the server has it. */
		send: (over: readonly string[] | null): readonly string[] | null => {
			if (draft === null) return null
			if (over === null && draft.sent.length === 0 && draft.text.trim() === draft.base) {
				forget()
				return null
			}
			const versions = over ?? [draft.base, ...draft.sent]
			writeDraft(storyId, field, userId, markSent(over === null ? draft : { ...draft, base: saved, sent: [] }))
			return versions
		},
	}
}

// Type to find a story or write a note, arrows to move, Enter to pick; Esc closes the picker, not the story
export function BlockerPicker(props: BlockerPickerProps) {
	const { storyId, blockers, note, savedNote, editingNote, onToggle, onNote, onClose } = props
	const { open: stories } = useBoardStories()
	const typed = useNoteDraft(props)
	const optionsFor = (query: string) =>
		blockerOptions({ query, stories, storyId, blockers, editingNote }).filter(o => o.kind === 'story' || !typed.overtaken)
	const options = optionsFor(typed.text)
	// By id, so a live update can't slide another story under the highlight
	const [activeId, setActiveId] = useState(() => (options[0] ? optionId(options[0]) : null))
	const active = options.findIndex(o => optionId(o) === activeId)
	const panelRef = useRef<HTMLFormElement>(null)
	const inputRef = useRef<HTMLInputElement>(null)
	const listId = useId()
	const statusId = useId()
	const number = typedNumber(typed.text)
	const isFull = blockers.length >= MAX_BLOCKERS

	useLayoutEffect(() => {
		panelRef.current?.scrollIntoView({ block: 'nearest' })
		inputRef.current?.setSelectionRange(BLOCKED_REASON_MAX, BLOCKED_REASON_MAX)
	}, [])
	useKeptFocus(pickerKey(storyId, editingNote), inputRef)

	const close = useRef(onClose)
	close.current = onClose
	useEffect(() => {
		const onPointerDown = (e: PointerEvent) => {
			if (e.target instanceof Node && !panelRef.current?.contains(e.target)) close.current(false)
		}
		document.addEventListener('pointerdown', onPointerDown)
		return () => document.removeEventListener('pointerdown', onPointerDown)
	}, [])

	const saveNote = (over: readonly string[] | null) => {
		const versions = typed.send(over)
		if (versions === null) onClose(true)
		else onNote(typed.text.trim(), versions)
	}
	const pick = (option: BlockerOption | undefined) => {
		if (option?.kind === 'note') saveNote(null)
		else if (option && option.refusal === null) {
			typed.forget()
			onToggle(option.story, option.isPicked)
		}
	}
	const moveTo = (option: BlockerOption | undefined) => {
		setActiveId(option ? optionId(option) : null)
		if (option) document.getElementById(`${listId}-${optionId(option)}`)?.scrollIntoView({ block: 'nearest' })
	}

	return (
		<form
			ref={panelRef}
			onSubmit={e => {
				e.preventDefault()
				pick(options[active])
			}}
			onKeyDown={e => {
				if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
				e.preventDefault()
				e.stopPropagation()
				typed.forget()
				onClose(true)
			}}
			// Hangs off the whole row: full width on a narrow card, under the value on a wide one
			className='absolute inset-x-3 top-full z-30 -mt-1 scroll-my-3 overflow-hidden rounded-md border border-slate-600 bg-slate-900 shadow-xl shadow-black/40 @md:left-[9.25rem]'
		>
			<input
				ref={inputRef}
				autoFocus
				role='combobox'
				aria-expanded
				aria-controls={listId}
				aria-label='Blocked by'
				aria-activedescendant={options[active] ? `${listId}-${activeId}` : undefined}
				aria-describedby={isFull ? statusId : undefined}
				autoComplete='off'
				value={typed.text}
				maxLength={BLOCKED_REASON_MAX}
				onChange={e => {
					typed.type(e.target.value)
					moveTo(optionsFor(e.target.value)[0])
				}}
				onKeyDown={e => {
					if (e.nativeEvent.isComposing) return
					if (e.key === 'ArrowDown') {
						e.preventDefault()
						moveTo(options[Math.min(active + 1, options.length - 1)])
					} else if (e.key === 'ArrowUp') {
						e.preventDefault()
						moveTo(options[active < 0 ? options.length - 1 : Math.max(active - 1, 0)])
					} else if (e.key === 'Tab' && !typed.overtaken) {
						onClose(false)
					}
				}}
				placeholder={editingNote ? 'Type a note' : 'Find a story or type a note'}
				className='w-full border-b border-slate-500 bg-slate-800 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 focus:outline-none md:text-xs'
			/>
			{typed.overtaken && (
				<div className='px-2 pb-2'>
					<DraftNote
						field='Note'
						onSaveDraft={() => saveNote([savedNote ?? ''])}
						onUseSaved={() => {
							typed.forget()
							onClose(true)
						}}
					>
						{savedNote ?? <span className='text-slate-400'>Empty</span>}
					</DraftNote>
				</div>
			)}
			<ul
				id={listId}
				role='listbox'
				aria-label='Blocked by'
				aria-multiselectable
				className={cn('max-h-60 overflow-y-auto', options.length > 0 && 'py-1')}
			>
				{options.map((option, i) => (
					<li
						key={optionId(option)}
						id={`${listId}-${optionId(option)}`}
						role='option'
						aria-selected={option.kind === 'story' && option.isPicked}
						aria-disabled={option.kind === 'story' && option.refusal !== null}
						onPointerMove={() => setActiveId(optionId(option))}
						// Keep focus in the input, so typing carries on after a click
						onPointerDown={e => e.preventDefault()}
						onMouseDown={e => e.preventDefault()}
						onClick={() => pick(option)}
						className={cn(
							'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs leading-5 text-slate-300',
							i === active && 'bg-slate-700/70',
							option.kind === 'story' && option.refusal !== null && 'cursor-not-allowed',
						)}
					>
						{option.kind === 'note' ? (
							<>
								{option.text === '' ? (
									<X className='h-3 w-3 shrink-0' aria-hidden />
								) : (
									<Plus className='h-3 w-3 shrink-0' aria-hidden />
								)}
								<span className='min-w-0 truncate'>
									{option.text === '' ? 'Remove note' : note === null ? 'Add note' : 'Change note to'}{' '}
									<span className='text-slate-100'>{option.text}</span>
								</span>
							</>
						) : (
							<>
								<span className='shrink-0'>{storyName(option.story.number)}</span>
								<span className={cn('min-w-0 flex-1 truncate', option.refusal === null && 'text-slate-100')}>
									{option.story.title}
								</span>
								{option.isPicked ? (
									<Check className='h-3.5 w-3.5 shrink-0 text-sky-300' aria-hidden />
								) : (
									<span className={cn('shrink-0', option.refusal === null && storyStateConfig[option.story.state].textClass)}>
										{option.refusal === 'waits' ? 'Waits for this' : storyStateConfig[option.story.state].label}
									</span>
								)}
							</>
						)}
					</li>
				))}
			</ul>
			{/* Always there, so a screen reader hears its words change */}
			<div id={statusId} role='status' className='text-slate-300'>
				{options.length === 0 && !typed.overtaken && (
					<p className='px-3 py-3 text-xs'>{number ? `No open story ${storyName(Number(number))}` : 'No other open stories'}</p>
				)}
				{isFull && <p className='border-t border-slate-700 px-3 py-1.5 text-[11px]'>{MAX_BLOCKERS} stories at most</p>}
			</div>
		</form>
	)
}
