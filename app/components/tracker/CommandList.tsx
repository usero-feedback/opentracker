import { useEffect, useRef, type ReactNode } from 'react'
import { useSingleKeys } from '~/hooks/use-single-keys'
import { cn } from '~/lib/utils'
import { commandKey } from '~/utils/platform'
import type { CommandRow, CommandSection } from './command-rows'
import { storyTypeConfig } from './constants'
import { Kbd } from './ShortcutsDialog'

export interface Command {
	isOpen: boolean
	sections: readonly CommandSection[]
	/** What the search came to, when its rows don't say so */
	note: ReactNode
	/** The same for a screen reader, rows included */
	status: string
	/** The stories are what was found before the last few letters */
	isStale: boolean
	/** The row Enter runs; with none, it shows the results page */
	active: CommandRow | null
	step: (by: 1 | -1) => void
	/** A click on a row */
	choose: (row: CommandRow) => void
	open: () => void
	/** Enter */
	submit: () => void
}

const optionId = (listId: string, rowId: string) => `${listId}-${rowId}`

/** What the search box needs to say which row is lit. */
export const comboboxProps = (listId: string, { isOpen, active }: Command) => ({
	role: 'combobox' as const,
	'aria-autocomplete': 'list' as const,
	'aria-expanded': isOpen,
	'aria-controls': isOpen ? listId : undefined,
	'aria-activedescendant': isOpen && active ? optionId(listId, active.id) : undefined,
})

function Row({ row, listId, isActive, onChoose }: { row: CommandRow; listId: string; isActive: boolean; onChoose: () => void }) {
	const singleKeys = useSingleKeys()
	const ref = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (isActive) ref.current?.scrollIntoView({ block: 'nearest' })
	}, [isActive])
	const type = row.story?.type ? storyTypeConfig[row.story.type] : null
	// Off, a letter would do nothing; Space and Cmd+C still do
	const keys = singleKeys || row.keys?.some(key => key === 'Space' || key === 'command') ? row.keys : undefined
	return (
		<div
			ref={ref}
			id={optionId(listId, row.id)}
			role='option'
			aria-selected={isActive}
			onClick={onChoose}
			className={cn(
				'flex h-8 cursor-pointer items-center justify-between gap-4 rounded px-2.5 text-xs',
				// The mouse only shades a row: lit, a nudge would choose what Enter does
				isActive ? 'bg-slate-700' : 'hover:bg-slate-700/50',
			)}
		>
			<span className={cn('flex min-w-0 items-center gap-2', row.isQuiet ? 'text-slate-400' : 'text-slate-100')}>
				{row.story && (
					<>
						{type ? (
							<type.icon aria-hidden className={cn('h-3.5 w-3.5 shrink-0', type.color)} />
						) : (
							<span className='w-3.5 shrink-0' />
						)}
						<span className='shrink-0 font-mono text-slate-400'>TR-{row.story.number}</span>
					</>
				)}
				<span className={row.about ? 'shrink-0' : 'truncate'}>{row.label}</span>
				{row.about && <span className='truncate text-slate-400'>{row.about}</span>}
			</span>
			<span className='flex shrink-0 items-center gap-1 text-slate-400'>
				{row.aside}
				{keys?.map(key => (
					<Kbd key={key}>{key === 'command' ? commandKey() : key}</Kbd>
				))}
			</span>
		</div>
	)
}

/** Under the search box: the stories found, then what can be done and where to go. */
export function CommandList({ id, command }: { id: string; command: Command }) {
	const { sections, note, status, isStale, active, choose } = command
	return (
		<div
			// Keeps the focus in the box, so a click here doesn't close this first
			onMouseDown={e => e.preventDefault()}
			className='absolute left-3 top-full z-30 mt-[5px] max-h-[calc(100dvh-4rem)] w-[34rem] max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-md border border-slate-600 bg-slate-800 p-1 shadow-xl shadow-slate-950/60'
		>
			<p role='status' className='sr-only'>
				{status}
			</p>
			{note && (
				<p aria-hidden className='truncate px-2.5 py-2 text-xs text-slate-400'>
					{note}
				</p>
			)}
			<div id={id} role='listbox' aria-label='Results'>
				{sections.map((section, i) => (
					<div
						key={section.id}
						role='group'
						aria-label={section.name}
						inert={isStale && section.id === 'stories'}
						className={cn(
							(i > 0 || (note && section.id !== 'stories')) &&
								"before:mx-1 before:my-1 before:block before:border-t before:border-slate-700 before:content-['']",
							isStale && section.id === 'stories' && 'opacity-40',
						)}
					>
						{section.heading && (
							<div aria-hidden className='truncate px-2.5 pb-1 pt-2 text-xs text-slate-400'>
								{section.heading}
							</div>
						)}
						{section.rows.map(row => (
							<Row key={row.id} row={row} listId={id} isActive={row === active} onChoose={() => choose(row)} />
						))}
					</div>
				))}
			</div>
		</div>
	)
}
