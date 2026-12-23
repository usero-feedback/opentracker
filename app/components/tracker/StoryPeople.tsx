import { ChevronDown, Plus, X } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useFetcher, useSubmit } from 'react-router'
import { z } from 'zod'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { MAX_OWNERS, type BoardPerson } from '~/utils/owners'
import { nameTooltip, nameWithEmail } from '~/utils/person-name'
import { useBoardPeople } from './BoardAccess'
import { ownerOpKey, type OwnerOp } from './owner-ops'
import { Monogram, useShownOwners } from './OwnerStack'
import { PeoplePicker } from './PeoplePicker'
import type { Story } from './types'

// relative: the picker hangs off the row
const rowClass = 'relative flex items-start gap-2 px-3 py-2'
const rowLabel = 'w-32 shrink-0 pt-1.5 text-xs text-slate-400 uppercase tracking-wide'

export function OwnersField({ story }: { story: Story }) {
	const { people, me } = useBoardPeople()
	const submit = useSubmit()
	const { owners, pending } = useShownOwners(story)
	const [picking, setPicking] = useState(false)
	const close = useCallback(() => setPicking(false), [])
	const ids = owners.flatMap(o => (o.userId === null ? [] : [o.userId]))

	const isSaving = (userId: string | null) => pending.some(op => op.userId === userId)
	const save = (type: OwnerOp['type'], userId: string | null) => {
		// A second click on the same person waits, or the server could run the two out of order
		if (userId === null || isSaving(userId)) return
		const op: OwnerOp = { type, storyId: story.id, userId }
		submit(jsonToFormData(op), { method: 'POST', navigate: false, fetcherKey: ownerOpKey(op) })
	}
	const toggle = ({ userId }: BoardPerson) => save(ids.includes(userId) ? 'removeOwner' : 'addOwner', userId)

	return (
		// Last row of the details table, whose own border closes it
		<div className={rowClass}>
			<span className={rowLabel}>Owners</span>
			<div className='flex min-w-0 flex-1 flex-wrap items-center gap-1.5'>
				{owners.map(owner => (
					<span
						key={owner.userId ?? owner.initials}
						className='inline-flex h-7 items-center gap-1.5 rounded-full bg-slate-700/70 pl-1 pr-0.5 text-xs text-slate-200'
					>
						<Monogram initials={owner.initials} mine={me !== null && owner.userId === me.userId} />
						<span className='max-w-[10rem] truncate' title={nameTooltip(owner.name, owner.email)}>
							{owner.name}
						</span>
						<button
							type='button'
							onClick={() => save('removeOwner', owner.userId)}
							disabled={isSaving(owner.userId)}
							className='inline-flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-slate-600 hover:text-slate-100'
							aria-label={`Remove owner ${owner.name === null ? owner.initials : nameWithEmail(owner.name, owner.email)}`}
						>
							<X className='h-3 w-3' />
						</button>
					</span>
				))}
				{owners.length === 0 && <span className='text-xs text-slate-500'>None</span>}
				<button
					type='button'
					onClick={() => setPicking(true)}
					className='inline-flex h-7 w-7 items-center justify-center rounded-full border border-dashed border-slate-600 text-slate-400 transition-colors hover:border-slate-400 hover:text-slate-100'
					aria-label='Add owner'
					aria-expanded={picking}
				>
					<Plus className='h-3.5 w-3.5' />
				</button>
				{picking && (
					<PeoplePicker
						people={people.filter(p => p.canOwn)}
						selected={new Set(ids)}
						onPick={toggle}
						onClose={close}
						label='Owners'
						max={MAX_OWNERS}
						meId={me?.userId ?? null}
					/>
				)}
			</div>
		</div>
	)
}

const SetRequester = z.object({ type: z.literal('setRequester'), userId: z.string() })

export function RequesterField({ story }: { story: Story }) {
	const { people, me } = useBoardPeople()
	const fetcher = useFetcher({ key: `requester-${story.id}` })
	const [picking, setPicking] = useState(false)
	const close = useCallback(() => setPicking(false), [])
	const pending = fetcher.formData ? SetRequester.safeParse(formDataToJson(fetcher.formData)) : null
	const pendingPerson = pending?.success ? people.find(p => p.userId === pending.data.userId) : undefined
	const requesterId = pendingPerson?.userId ?? story.requestedById
	const requester = people.find(p => p.userId === requesterId)
	const { name, email } = pendingPerson ?? { name: story.requestedBy, email: story.requestedByEmail }

	return (
		<div className={`${rowClass} border-b border-slate-700`}>
			<span className={rowLabel}>Requester</span>
			<div className='min-w-0 flex-1'>
				<button
					type='button'
					onClick={() => setPicking(true)}
					className='group inline-flex h-7 max-w-full items-center gap-1.5 rounded-full pl-1 pr-2 text-xs text-slate-200 transition-colors hover:bg-slate-700/70'
					title={nameTooltip(name, email)}
					aria-label={`Requester: ${name === null ? 'unknown' : nameWithEmail(name, email)}. Change requester`}
					aria-expanded={picking}
				>
					<Monogram initials={requester?.initials ?? '?'} mine={me !== null && requesterId === me.userId} />
					<span className='truncate'>{name ?? 'Unknown'}</span>
					<ChevronDown className='h-3 w-3 shrink-0 text-slate-500 group-hover:text-slate-300' aria-hidden />
				</button>
				{picking && (
					<PeoplePicker
						people={people}
						selected={new Set(requesterId ? [requesterId] : [])}
						onPick={person => {
							setPicking(false)
							// Against the person shown, or picking the old requester back mid-save would do nothing
							if (person.userId !== requesterId) {
								fetcher.submit(jsonToFormData({ type: 'setRequester', storyId: story.id, userId: person.userId }), {
									method: 'POST',
								})
							}
						}}
						onClose={close}
						label='Requester'
						meId={me?.userId ?? null}
					/>
				)}
			</div>
		</div>
	)
}
