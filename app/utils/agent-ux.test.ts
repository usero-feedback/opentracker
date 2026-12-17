import { describe, expect, it } from 'vitest'
import { keyDisplayName, startedAgo, startedAgoLong } from './agent-presence'
import { isProofUrl, isPullRequestUrl, proofUrlLabel } from './proof-url'
import { latestRejectionReason, rejectionComment } from './rejection'
import { startStamp } from './tracker-db.server'

describe('startStamp', () => {
	const now = new Date('2026-12-17T10:00:00Z')
	it('stamps on started, clears on unstarted and unscheduled, leaves the rest alone', () => {
		expect(startStamp('started', 'k1', now)).toEqual({ startedAt: now, startedByKeyId: 'k1' })
		expect(startStamp('started', null, now)).toEqual({ startedAt: now, startedByKeyId: null })
		for (const state of ['unstarted', 'unscheduled'] as const)
			expect(startStamp(state, 'k1', now)).toEqual({ startedAt: null, startedByKeyId: null })
		for (const state of ['finished', 'delivered', 'accepted', 'rejected', undefined] as const)
			expect(startStamp(state, 'k1', now)).toEqual({ startedAt: undefined, startedByKeyId: undefined })
	})
})

describe('agent presence', () => {
	it('shows a key named like an email by its local part only', () => {
		expect(keyDisplayName('will@example.com')).toBe('will')
		expect(keyDisplayName(' claude-laptop ')).toBe('claude-laptop')
		expect(keyDisplayName('Claude @ laptop')).toBe('Claude @ laptop')
	})

	it('formats how long ago in minutes, hours and days', () => {
		const now = new Date('2026-12-17T10:00:00Z')
		const ago = (ms: number) => startedAgo(new Date(now.getTime() - ms), now)
		expect(ago(20_000)).toBe('now')
		expect(ago(12 * 60_000)).toBe('12m')
		expect(ago(3 * 3_600_000)).toBe('3h')
		expect(ago(50 * 3_600_000)).toBe('2d')
		expect(startedAgoLong(new Date(now.getTime() - 60_000), now)).toBe('1 minute ago')
		expect(startedAgoLong(new Date(now.getTime() - 2 * 3_600_000), now)).toBe('2 hours ago')
	})
})

describe('proof link', () => {
	it('accepts http and https only', () => {
		expect(isProofUrl('https://github.com/o/r/pull/1')).toBe(true)
		expect(isProofUrl('http://localhost:5173/preview')).toBe(true)
		expect(isProofUrl('javascript:alert(1)')).toBe(false)
		expect(isProofUrl('github.com/o/r/pull/1')).toBe(false)
		expect(isProofUrl(`https://x.com/${'a'.repeat(2000)}`)).toBe(false)
	})

	it('labels by host and path and spots pull requests', () => {
		expect(proofUrlLabel('https://www.github.com/o/r/pull/42/')).toBe('github.com/o/r/pull/42')
		expect(proofUrlLabel('https://pr-42.preview.example.com/')).toBe('pr-42.preview.example.com')
		expect(isPullRequestUrl('https://github.com/o/r/pull/42')).toBe(true)
		expect(isPullRequestUrl('https://gitlab.com/o/r/-/merge_requests/7')).toBe(true)
		expect(isPullRequestUrl('https://pr-42.preview.example.com/')).toBe(false)
	})
})

describe('rejection', () => {
	it('prefixes a reason and skips an empty one', () => {
		expect(rejectionComment(' Too slow ')).toBe('Rejected: Too slow')
		expect(rejectionComment('   ')).toBeNull()
		expect(rejectionComment(undefined)).toBeNull()
	})

	it('finds the newest rejection comment in any order', () => {
		const comments = [
			{ content: 'Rejected: second', createdAt: new Date(2) },
			{ content: 'Shipped in abc123', createdAt: new Date(3) },
			{ content: 'Rejected: first', createdAt: new Date(1) },
		]
		expect(latestRejectionReason(comments)).toBe('second')
		expect(latestRejectionReason([{ content: 'nothing', createdAt: new Date(1) }])).toBeNull()
	})
})
