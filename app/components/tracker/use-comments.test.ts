import { describe, expect, it } from 'vitest'
import type { Comment } from './types'
import { mergeComments } from './use-comments'

const comment = (id: string, minute: number): Comment => ({
	id,
	content: id,
	author: null,
	authorEmail: null,
	agent: null,
	createdAt: new Date(Date.UTC(2026, 11, 18, 10, minute)),
})

describe('mergeComments', () => {
	it('adds what is new, once, in the order it was written', () => {
		const merged = mergeComments([comment('a', 1), comment('b', 2)], [comment('a', 1), comment('b', 2), comment('c', 3)])
		expect(merged.map(c => c.id)).toEqual(['a', 'b', 'c'])
	})

	it('keeps a comment just posted when an older load lands after it', () => {
		const merged = mergeComments([comment('a', 1), comment('mine', 5)], [comment('a', 1), comment('agent', 3)])
		expect(merged.map(c => c.id)).toEqual(['a', 'agent', 'mine'])
	})
})
