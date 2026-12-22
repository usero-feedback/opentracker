import { Check, Plus } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '~/lib/utils'
import { BLOCKED_REASON_MAX } from '~/utils/blocked'
import { MAX_BLOCKERS, storyName, type StoryBlocker } from '~/utils/blockers'
import { useBoardStories } from './BoardAccess'
import { blockerOptions, typedNumber, type BlockerOption } from './blocker-options'
import { storyStateConfig } from './constants'

interface BlockerPickerProps {
	storyId: string
	blockers: readonly StoryBlocker[]
	note: string | null
	/** Opens on the note's text, to change it */
	editingNote: boolean
	onToggle: (story: StoryBlocker, isPicked: boolean) => void
	onNote: (text: string) => void
	/** byKey when Esc closed it, so the focus has somewhere to go back to */
	onClose: (byKey: boolean) => void
}

const optionKey = (option: BlockerOption) => (option.kind === 'note' ? 'note' : option.story.id)

// Type to find a story or write a note, arrows to move, Enter to pick; Esc closes the picker, not the story
export function BlockerPicker({ storyId, blockers, note, editingNote, onToggle, onNote, onClose }: BlockerPickerProps) {
	const { open: stories } = useBoardStories()
	const [query, setQuery] = useState(editingNote ? (note ?? '') : '')
	const [activeIndex, setActiveIndex] = useState(0)
	const panelRef = useRef<HTMLFormElement>(null)
	const inputRef = useRef<HTMLInputElement>(null)
	const listId = useId()
	const options = blockerOptions({ query, stories, storyId, blockers, editingNote })
	const active = Math.min(activeIndex, Math.max(options.length - 1, 0))
	const number = typedNumber(query)

	useEffect(() => {
		panelRef.current?.scrollIntoView({ block: 'nearest' })
		inputRef.current?.setSelectionRange(BLOCKED_REASON_MAX, BLOCKED_REASON_MAX)
	}, [])

	const close = useRef(onClose)
	close.current = onClose
	useEffect(() => {
		const onPointerDown = (e: PointerEvent) => {
			if (e.target instanceof Node && !panelRef.current?.contains(e.target)) close.current(false)
		}
		document.addEventListener('pointerdown', onPointerDown)
		return () => document.removeEventListener('pointerdown', onPointerDown)
	}, [])

	const pick = (option: BlockerOption | undefined) => {
		if (option?.kind === 'note') onNote(option.text)
		else if (option && option.refusal === null) onToggle(option.story, option.isPicked)
	}
	const moveTo = (index: number) => {
		setActiveIndex(index)
		document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: 'nearest' })
	}

	return (
		<form
			ref={panelRef}
			onSubmit={e => {
				e.preventDefault()
				pick(options[active])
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
				aria-activedescendant={options.length > 0 ? `${listId}-${active}` : undefined}
				autoComplete='off'
				value={query}
				maxLength={BLOCKED_REASON_MAX}
				onChange={e => {
					setQuery(e.target.value)
					moveTo(0)
				}}
				onKeyDown={e => {
					if (e.nativeEvent.isComposing) return
					if (e.key === 'Escape') {
						e.preventDefault()
						e.stopPropagation()
						onClose(true)
					} else if (e.key === 'ArrowDown') {
						e.preventDefault()
						moveTo(Math.min(active + 1, options.length - 1))
					} else if (e.key === 'ArrowUp') {
						e.preventDefault()
						moveTo(Math.max(active - 1, 0))
					} else if (e.key === 'Tab') {
						onClose(false)
					}
				}}
				placeholder='Find a story or type a note'
				className='w-full border-b border-slate-500 bg-slate-800 px-3 py-2 text-base text-slate-100 placeholder:text-slate-400 focus:outline-none md:text-xs'
			/>
			<ul id={listId} role='listbox' aria-label='Blocked by' aria-multiselectable className='max-h-60 overflow-y-auto py-1'>
				{options.map((option, i) => (
					<li
						key={optionKey(option)}
						id={`${listId}-${i}`}
						role='option'
						aria-selected={option.kind === 'story' && option.isPicked}
						aria-disabled={option.kind === 'story' && option.refusal !== null}
						onPointerMove={() => setActiveIndex(i)}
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
								<Plus className='h-3 w-3 shrink-0' aria-hidden />
								<span className='min-w-0 truncate'>
									{note === null ? 'Add note' : 'Change note to'} <span className='text-slate-100'>{option.text}</span>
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
				{options.length === 0 && (
					<li className='px-3 py-2 text-xs text-slate-300'>
						{number ? `No open story ${storyName(Number(number))}` : 'No other open stories'}
					</li>
				)}
			</ul>
			{blockers.length >= MAX_BLOCKERS && (
				<p className='border-t border-slate-700 px-3 py-1.5 text-[11px] text-slate-300'>{MAX_BLOCKERS} stories at most</p>
			)}
		</form>
	)
}
