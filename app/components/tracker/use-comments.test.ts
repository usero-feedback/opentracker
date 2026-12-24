import { describe, expect, it } from 'vitest'
import type { SentComment } from './sent-comments'
import type { Comment } from './types'
import { mergeComments, withSent } from './use-comments'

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

describe('withSent', () => {
	const sent = (state: SentComment['state'], c: Comment): SentComment => ({
		projectId: 'p',
		storyId: 's',
		storyNumber: 1,
		userId: 'me',
		comment: c,
		count: 1,
		state,
		error: null,
	})
	const ids = (comments: Comment[]) => comments.map(c => c.id)

	it('puts comments on their way last, in the order they were written, whatever this clock says', () => {
		const loaded = [comment('a', 10)]
		expect(ids(withSent(loaded, [sent('sending', comment('one', 2)), sent('sending', comment('two', 1))]))).toEqual([
			'a',
			'one',
			'two',
		])
	})

	it('shows one once when the list has it before its save has answered', () => {
		const loaded = [comment('one', 2), comment('agent', 3)]
		expect(ids(withSent(loaded, [sent('sending', comment('one', 2)), sent('sending', comment('two', 2))]))).toEqual([
			'one',
			'agent',
			'two',
		])
	})

	it('keeps a saved one that an older list lacks, in its place, and once when the list has it', () => {
		const mine = sent('saved', comment('mine', 2))
		expect(ids(withSent([comment('a', 1), comment('agent', 3)], [mine]))).toEqual(['a', 'mine', 'agent'])
		expect(ids(withSent([comment('a', 1), comment('mine', 2)], [mine]))).toEqual(['a', 'mine'])
	})

	it('leaves out one that failed', () => {
		expect(ids(withSent([comment('a', 1)], [sent('failed', comment('mine', 2))]))).toEqual(['a'])
	})
})
