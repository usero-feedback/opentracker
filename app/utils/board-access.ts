export type BoardAccess = 'owner' | 'viewer'

/** Owner edits; anyone may view a public board; otherwise null, which callers treat as not found. */
export function boardAccess(project: { userId: string; isPublic: boolean } | null, userId: string | null): BoardAccess | null {
	if (!project) return null
	if (userId !== null && project.userId === userId) return 'owner'
	return project.isPublic ? 'viewer' : null
}

/** Board action intents a viewer may run: reads only. Everything else is owner-only. */
export const VIEWER_INTENTS: ReadonlySet<string> = new Set(['getComments'])

export function canRunIntent(access: BoardAccess | null, intent: string): boolean {
	return access === 'owner' || (access === 'viewer' && VIEWER_INTENTS.has(intent))
}
