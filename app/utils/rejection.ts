export const REJECTION_PREFIX = 'Rejected: '
export const REJECTION_REASON_MAX = 2000

/** The comment a reject with a reason leaves; null when there is no reason to record. */
export function rejectionComment(reason: string | undefined): string | null {
	const text = reason?.trim() ?? ''
	return text ? `${REJECTION_PREFIX}${text}` : null
}

/** The newest "Rejected: " comment's reason, comments in any order. One from before `rejectedAt` belongs to another reject. */
export function latestRejectionReason(
	comments: ReadonlyArray<{ content: string; createdAt: Date }>,
	rejectedAt: Date | null = null,
): string | null {
	let latest: { content: string; createdAt: Date } | null = null
	for (const comment of comments) {
		if (!comment.content.startsWith(REJECTION_PREFIX)) continue
		if (rejectedAt && comment.createdAt < rejectedAt) continue
		if (!latest || comment.createdAt >= latest.createdAt) latest = comment
	}
	return latest ? latest.content.slice(REJECTION_PREFIX.length) : null
}
