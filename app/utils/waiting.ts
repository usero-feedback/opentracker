const DAY_MS = 24 * 60 * 60 * 1000

/** Finished work nobody has accepted or rejected yet. */
export const WAITING_STATES = ['finished', 'delivered'] as const

export function isWaiting(state: string): boolean {
	return (WAITING_STATES as readonly string[]).includes(state)
}

/** "6 days", counted in whole 24 hours so every time zone agrees; null before the first. */
export function waitedText(finishedAt: Date, now: Date): string | null {
	const days = Math.floor((now.getTime() - finishedAt.getTime()) / DAY_MS)
	if (days < 1) return null
	return days === 1 ? '1 day' : `${days} days`
}
