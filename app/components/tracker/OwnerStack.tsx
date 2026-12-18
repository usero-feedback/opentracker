import { useFetcher } from 'react-router'
import { z } from 'zod'
import { cn } from '~/lib/utils'
import { formDataToJson } from '~/utils/deserialise'
import type { StoryOwner } from '~/utils/owners'
import { useBoardPeople } from './BoardAccess'
import type { Story } from './types'

export const ownersFetcherKey = (storyId: string) => `owners-${storyId}`

const SetOwners = z.object({ type: z.literal('setOwners'), userIds: z.array(z.string()) })

/** The owners as saved, or as just picked while that save is on its way. */
export function useShownOwners(story: Pick<Story, 'id' | 'owners'>): StoryOwner[] {
	const { people } = useBoardPeople()
	const fetcher = useFetcher({ key: ownersFetcherKey(story.id) })
	if (!fetcher.formData) return story.owners
	const pending = SetOwners.safeParse(formDataToJson(fetcher.formData))
	if (!pending.success) return story.owners
	return pending.data.userIds.flatMap(id => {
		// An owner who has left the project is on the story but not in people
		const person = story.owners.find(o => o.userId === id) ?? people.find(p => p.userId === id)
		return person ? [{ userId: person.userId, email: person.email, name: person.name, initials: person.initials }] : []
	})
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
	const names = owners.map(o => o.name ?? o.initials)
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
