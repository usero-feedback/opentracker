import { Check } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '~/lib/utils'
import type { BoardPerson } from '~/utils/owners'
import { emailName } from '~/utils/person-name'
import { Monogram } from './OwnerStack'

interface PeoplePickerProps {
	people: BoardPerson[]
	selected: ReadonlySet<string>
	onPick: (person: BoardPerson) => void
	onClose: () => void
	label: string
	/** Unselected people can't be picked once this many are selected */
	max?: number
	meId?: string | null
}

// A team shares its email domain, so the domain only counts once an @ is typed
export function matchesQuery({ name, email }: Pick<BoardPerson, 'name' | 'email'>, query: string): boolean {
	const q = query.trim().toLowerCase()
	return (q.includes('@') ? [email] : [name, emailName(email)]).some(text => text.toLowerCase().includes(q))
}

// Type to filter, arrows to move, Enter to pick; Esc closes the picker, not the story
export function PeoplePicker({ people, selected, onPick, onClose, label, max, meId }: PeoplePickerProps) {
	const [query, setQuery] = useState('')
	const [active, setActive] = useState(0)
	const panelRef = useRef<HTMLDivElement>(null)
	const listId = useId()
	const shown = people.filter(p => matchesQuery(p, query))
	const full = max !== undefined && selected.size >= max
	const disabled = (p: BoardPerson) => full && !selected.has(p.userId)

	// A row near the bottom of the column would open its list out of sight
	useEffect(() => panelRef.current?.scrollIntoView({ block: 'nearest' }), [])

	useEffect(() => {
		const onPointerDown = (e: PointerEvent) => {
			if (e.target instanceof Node && !panelRef.current?.contains(e.target)) onClose()
		}
		document.addEventListener('pointerdown', onPointerDown)
		return () => document.removeEventListener('pointerdown', onPointerDown)
	}, [onClose])

	const pick = (person: BoardPerson | undefined) => {
		if (person && !disabled(person)) onPick(person)
	}

	return (
		<div
			ref={panelRef}
			// Hangs off the whole row: full width on a narrow card, under the value on a wide one
			className='absolute inset-x-3 top-full z-30 -mt-1 scroll-my-3 overflow-hidden @md:left-[9.25rem] @md:right-auto @md:w-72 rounded-md border border-slate-600 bg-slate-900 shadow-xl shadow-black/40'
		>
			<input
				autoFocus
				role='combobox'
				aria-expanded
				aria-controls={listId}
				aria-label={label}
				aria-activedescendant={shown[active] ? `${listId}-${shown[active].userId}` : undefined}
				value={query}
				onChange={e => {
					setQuery(e.target.value)
					setActive(0)
				}}
				onKeyDown={e => {
					if (e.key === 'Escape') {
						e.preventDefault()
						e.stopPropagation()
						onClose()
					} else if (e.key === 'ArrowDown') {
						e.preventDefault()
						setActive(i => Math.min(i + 1, shown.length - 1))
					} else if (e.key === 'ArrowUp') {
						e.preventDefault()
						setActive(i => Math.max(i - 1, 0))
					} else if (e.key === 'Enter') {
						e.preventDefault()
						pick(shown[active])
					} else if (e.key === 'Tab') {
						onClose()
					}
				}}
				placeholder='Type a name'
				className='w-full border-b border-field bg-slate-800 px-3 py-2 text-base text-slate-100 placeholder:text-slate-500 focus:outline-none md:text-xs'
			/>
			<ul
				id={listId}
				role='listbox'
				aria-label={label}
				aria-multiselectable={max !== undefined}
				className='max-h-60 overflow-y-auto py-1'
			>
				{shown.map((person, i) => {
					const isSelected = selected.has(person.userId)
					return (
						<li
							key={person.userId}
							id={`${listId}-${person.userId}`}
							role='option'
							aria-selected={isSelected}
							aria-disabled={disabled(person)}
							onPointerEnter={() => setActive(i)}
							// Keep focus in the input, so typing carries on after a click
							onPointerDown={e => e.preventDefault()}
							onClick={() => pick(person)}
							className={cn(
								'flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-xs',
								i === active ? 'bg-slate-700/70' : '',
								disabled(person) && 'cursor-not-allowed opacity-40',
							)}
						>
							<Monogram initials={person.initials} mine={person.userId === meId} />
							<span className='min-w-0 flex-1'>
								<span className='block truncate text-slate-100'>
									{person.name}
									{person.userId === meId && <span className='text-slate-500'> (you)</span>}
								</span>
								<span className='block truncate text-[11px] text-slate-500'>{person.email}</span>
							</span>
							{isSelected && <Check className='h-3.5 w-3.5 shrink-0 text-sky-300' aria-hidden />}
						</li>
					)
				})}
				{shown.length === 0 && <li className='px-3 py-2 text-xs text-slate-500'>No one matches</li>}
			</ul>
			{full && <p className='border-t border-slate-700 px-3 py-1.5 text-[11px] text-slate-500'>{max} owners at most</p>}
		</div>
	)
}
