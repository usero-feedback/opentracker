import { useFetchers } from 'react-router'
import { cn } from '~/lib/utils'
import { formDataToJson } from '~/utils/deserialise'
import type { StoryOwner } from '~/utils/owners'
import { nameWithEmail } from '~/utils/person-name'
import { useBoardPeople } from './BoardAccess'
import { applyOwnerOps, isOwnerOpKey, parseOwnerOp, type OwnerOp } from './owner-ops'
import type { Story } from './types'

/** The owners as saved plus the adds and removes on their way, and those ops. */
export function useShownOwners(story: Pick<Story, 'id' | 'owners'>): { owners: StoryOwner[]; pending: OwnerOp[] } {
	const { people } = useBoardPeople()
	const pending = useFetchers().flatMap(f => {
		if (!f.formData || !isOwnerOpKey(f.key, story.id)) return []
		return parseOwnerOp(formDataToJson(f.formData)) ?? []
	})
	return { owners: applyOwnerOps(story.owners, people, pending), pending }
}

/** A person's initials in a small circle; yours are lit so your own work stands out on the board. */
export function Monogram({ initials, mine }: { initials: string; mine?: boolean }) {
	return (
		<span
			aria-hidden
			className={cn(
				'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold leading-none tracking-tight',
				mine ? 'bg-sky-700 text-white' : 'bg-slate-600 text-slate-100',
			)}
		>
			{initials}
		</span>
	)
}

const MAX_SHOWN = 2

/** Up to two owners' initials on a card, then +N; the team gets names on hover, the public only initials. */
export function OwnerStack({ owners, meId }: { owners: StoryOwner[]; meId: string | null }) {
	if (owners.length === 0) return null
	const isMe = (owner: StoryOwner) => meId !== null && owner.userId === meId
	// You come first, so +N never hides that a story is yours
	const shown = [...owners.filter(isMe), ...owners.filter(o => !isMe(o))].slice(0, MAX_SHOWN)
	const extra = owners.length - shown.length
	const names = owners.map(o => (o.name === null ? o.initials : nameWithEmail(o.name, o.email)))
	const label = `Owned by ${names.join(', ')}`
	return (
		<span
			className='mr-1 inline-flex shrink-0 items-center gap-0.5'
			title={label}
			aria-label={label}
			role='img'
			data-testid='owners'
		>
			{shown.map((owner, i) => (
				<Monogram key={owner.userId ?? `${owner.initials}-${i}`} initials={owner.initials} mine={isMe(owner)} />
			))}
			{extra > 0 && (
				<span aria-hidden className='pl-0.5 text-[10px] font-semibold tabular-nums text-slate-400'>
					+{extra}
				</span>
			)}
		</span>
	)
}
