import { useId, useRef, useState } from 'react'
import { useFetchers, useSubmit } from 'react-router'
import { Plus, X } from 'lucide-react'
import { cn } from '~/lib/utils'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { labelChip, labelText } from '~/utils/label-colors'
import { EpicMark } from './EpicMark'
import { applyLabelOps, labelOptions, parseLabelOp, type LabelOp, type LabelOption } from './label-ops'
import type { Label } from './types'

interface StoryLabelsProps {
	storyId: string
	labels: Label[]
	allLabels: Label[]
}

function usePendingLabelOps(storyId: string): LabelOp[] {
	const ops: LabelOp[] = []
	for (const f of useFetchers()) {
		if (f.state === 'idle' || !f.formData) continue
		try {
			const op = parseLabelOp(formDataToJson(f.formData))
			if (op?.storyId === storyId) ops.push(op)
		} catch {
			// Not a JSON submission
		}
	}
	return ops
}

// Label ops run on their own fetchers so they never close the card or touch unsaved edits
export function StoryLabels({ storyId, labels, allLabels }: StoryLabelsProps) {
	const submit = useSubmit()
	const pendingOps = usePendingLabelOps(storyId)
	const shown = applyLabelOps(labels, allLabels, pendingOps)
	const [isPicking, setIsPicking] = useState(false)
	const [query, setQuery] = useState('')
	const [activeIndex, setActiveIndex] = useState(0)
	const inputRef = useRef<HTMLInputElement>(null)
	const listId = useId()

	const options = labelOptions(query, allLabels, shown)
	const active = Math.min(activeIndex, Math.max(options.length - 1, 0))

	const send = (op: LabelOp) => {
		submit(jsonToFormData(op), { method: 'POST', navigate: false, fetcherKey: `label-${crypto.randomUUID()}` })
	}

	const pick = (option: LabelOption | undefined) => {
		if (!option) return
		if (option.kind === 'existing') send({ type: 'addLabel', storyId, labelId: option.label.id })
		else send({ type: 'createLabel', storyId, name: option.name })
		setQuery('')
		setActiveIndex(0)
		inputRef.current?.focus()
	}

	const close = () => {
		setIsPicking(false)
		setQuery('')
		setActiveIndex(0)
	}

	const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault()
			if (options.length === 0) return
			const step = e.key === 'ArrowDown' ? 1 : -1
			setActiveIndex((active + step + options.length) % options.length)
		} else if (e.key === 'Escape') {
			// Close the picker only, not the whole card
			e.preventDefault()
			e.stopPropagation()
			close()
		}
	}

	return (
		<div className='flex flex-wrap items-center gap-2'>
			{shown.map(label => {
				const isPending = label.id.startsWith('pending:')
				return (
					<span
						key={label.id}
						className={cn(
							'inline-flex items-center gap-1 text-xs px-2 py-1 rounded font-medium wrap-anywhere transition-opacity',
							isPending && 'opacity-60',
						)}
						style={labelChip(label.color)}
					>
						<EpicMark labelId={label.id} className='mr-0' />
						{label.name}
						{!isPending && (
							<button
								type='button'
								onClick={() => send({ type: 'removeLabel', storyId, labelId: label.id })}
								className='hover:opacity-70'
								aria-label={`Remove ${label.name} label`}
							>
								<X className='h-3 w-3' />
							</button>
						)}
					</span>
				)
			})}

			{isPicking ? (
				<form
					className='relative'
					onSubmit={e => {
						e.preventDefault()
						pick(options[active])
					}}
				>
					<input
						ref={inputRef}
						autoFocus
						value={query}
						onChange={e => {
							setQuery(e.target.value)
							setActiveIndex(0)
						}}
						onKeyDown={handleKeyDown}
						onBlur={close}
						maxLength={50}
						placeholder='Label name'
						role='combobox'
						aria-label='Add label'
						aria-expanded={options.length > 0}
						aria-controls={listId}
						aria-activedescendant={options.length > 0 ? `${listId}-${active}` : undefined}
						autoComplete='off'
						className='h-8 w-44 px-2 text-xs rounded bg-slate-700 border border-blue-400 text-slate-200 placeholder:text-slate-500 focus:outline-none'
					/>
					{options.length > 0 && (
						<ul
							id={listId}
							role='listbox'
							className='absolute left-0 top-full mt-1 z-20 w-56 max-h-56 overflow-y-auto py-1 rounded-md border border-slate-600 bg-slate-800 shadow-lg'
						>
							{options.map((option, i) => (
								<li
									key={option.kind === 'existing' ? option.label.id : 'create'}
									id={`${listId}-${i}`}
									role='option'
									aria-selected={i === active}
									// mousedown keeps focus in the input so blur doesn't close the picker first
									onMouseDown={e => {
										e.preventDefault()
										pick(option)
									}}
									onMouseEnter={() => setActiveIndex(i)}
									className={cn(
										'flex items-center gap-2 px-2.5 py-1.5 text-xs cursor-pointer text-slate-200',
										i === active && 'bg-slate-700',
									)}
								>
									{option.kind === 'existing' ? (
										<>
											<span
												className='w-2 h-2 rounded-full shrink-0'
												style={{ backgroundColor: labelText(option.label.color) }}
											/>
											<span className='truncate'>{option.label.name}</span>
										</>
									) : (
										<>
											<Plus className='h-3 w-3 shrink-0 text-slate-400' />
											<span className='truncate'>
												Create <span style={{ color: labelText(option.color) }}>{option.name}</span>
											</span>
										</>
									)}
								</li>
							))}
						</ul>
					)}
				</form>
			) : (
				<button
					type='button'
					onClick={() => setIsPicking(true)}
					className='h-8 w-8 flex items-center justify-center rounded border border-dashed border-slate-600 hover:border-slate-400 hover:bg-slate-700/50 transition-colors'
					aria-label='Add label'
				>
					<Plus className='h-3.5 w-3.5 text-slate-500' />
				</button>
			)}
		</div>
	)
}
