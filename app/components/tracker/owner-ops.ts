import { z } from 'zod'
import type { BoardPerson, StoryOwner } from '~/utils/owners'

const OwnerOpSchema = z.object({ type: z.enum(['addOwner', 'removeOwner']), storyId: z.string(), userId: z.string() })
export type OwnerOp = z.infer<typeof OwnerOpSchema>

const keyPrefix = (storyId: string) => `owner-${storyId}-`

/** One fetcher per person, so changing a second owner never cancels the first one's save. */
export const ownerOpKey = (op: OwnerOp) => `${keyPrefix(op.storyId)}${op.userId}`
export const isOwnerOpKey = (key: string, storyId: string) => key.startsWith(keyPrefix(storyId))

export function parseOwnerOp(data: Record<string, unknown>): OwnerOp | null {
	const op = OwnerOpSchema.safeParse(data)
	return op.success ? op.data : null
}

/** The story's owners as they will be once the in-flight ops land. */
export function applyOwnerOps(
	owners: StoryOwner[],
	people: ReadonlyArray<Omit<BoardPerson, 'canOwn'>>,
	ops: readonly OwnerOp[],
): StoryOwner[] {
	let result = owners
	for (const op of ops) {
		if (op.type === 'removeOwner') {
			result = result.filter(o => o.userId !== op.userId)
		} else if (!result.some(o => o.userId === op.userId)) {
			const person = people.find(p => p.userId === op.userId)
			if (person) {
				const { userId, email, name, initials } = person
				result = [...result, { userId, email, name, initials }]
			}
		}
	}
	return result
}
