import { z } from 'zod'
import type { StoryBlocker } from '~/utils/blockers'

const BlockerOpSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('addBlocker'), storyId: z.string(), blocker: z.string() }),
	z.object({ type: z.literal('removeBlocker'), storyId: z.string(), blockerId: z.string() }),
])
export type BlockerOp = z.infer<typeof BlockerOpSchema>

/** The board always adds by id. */
export const blockerIdOf = (op: BlockerOp) => (op.type === 'addBlocker' ? op.blocker : op.blockerId)

const keyPrefix = (storyId: string) => `blocker-${storyId}-`

/** One fetcher per blocker, so changing a second one never cancels the first one's save. */
export const blockerOpKey = (op: BlockerOp) => `${keyPrefix(op.storyId)}${blockerIdOf(op)}`
export const isBlockerOpKey = (key: string, storyId: string) => key.startsWith(keyPrefix(storyId))

export function parseBlockerOp(data: Record<string, unknown>): BlockerOp | null {
	const op = BlockerOpSchema.safeParse(data)
	return op.success ? op.data : null
}

/** The story's blockers as they will be once the in-flight ops land. */
export function applyBlockerOps(
	blockers: readonly StoryBlocker[],
	stories: readonly StoryBlocker[],
	ops: readonly BlockerOp[],
): readonly StoryBlocker[] {
	let result = blockers
	for (const op of ops) {
		const id = blockerIdOf(op)
		if (op.type === 'removeBlocker') {
			result = result.filter(b => b.id !== id)
		} else if (!result.some(b => b.id === id)) {
			const story = stories.find(s => s.id === id)
			if (story) {
				const { number, title, state } = story
				result = [...result, { id, number, title, state }].sort((a, b) => a.number - b.number)
			}
		}
	}
	return result
}
