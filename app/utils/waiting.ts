const DAY_MS = 24 * 60 * 60 * 1000

/** Finished work nobody has accepted or rejected yet. */
export const WAITING_STATES = ['finished', 'delivered'] as const

export function isWaiting(state: string): boolean {
	return (WAITING_STATES as readonly string[]).includes(state)
}

/** Whole 24 hours since it was finished; null before the first. The server counts them, so a page and its browser always agree. */
export function daysWaited(finishedAt: Date | null, now: Date): number | null {
	if (finishedAt === null) return null
	const days = Math.floor((now.getTime() - finishedAt.getTime()) / DAY_MS)
	return days < 1 ? null : days
}

export const waitedText = (days: number): string => (days === 1 ? '1 day' : `${days} days`)
