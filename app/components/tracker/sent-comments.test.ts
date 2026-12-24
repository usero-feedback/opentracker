import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runBoardAction } from '~/utils/board-action'
import { jsonToFormData } from '~/utils/deserialise'
import { readPosts } from '~/utils/story-drafts'
import { SentComments } from './sent-comments'
import type { Comment } from './types'

vi.mock('~/hooks/use-toast', () => ({ toast: vi.fn() }))

const comment = (id: string, content = id): Comment => ({
	id,
	content,
	author: 'Sam',
	authorEmail: null,
	agent: null,
	createdAt: new Date(),
})

let store: SentComments
let asked: string[]
let answers: Map<string, { answer: (result: unknown) => void; drop: () => void }>
let storyId: string
let stories = 0

beforeEach(() => {
	store = new SentComments()
	asked = []
	answers = new Map()
	storyId = `story-${stories++}`
})

/** Posts it as the comment box does, through the board's own save. */
function post(sent: Comment, count: number, on = storyId) {
	const { id, content } = sent
	store.post({ storyId: on, userId: 'me', comment: sent, count }, async () => {
		asked.push(id)
		const body = jsonToFormData({ type: 'addComment', id, storyId: on, content })
		await runBoardAction(
			new Request('http://localhost/tracker/p', { method: 'POST', body }),
			() => new Promise((answer, reject) => answers.set(id, { answer, drop: () => reject(new TypeError('Failed to fetch')) })),
		)
	})
}
const states = () => store.list().map(c => `${c.comment.id} ${c.state}`)
const stored = () => readPosts(storyId, 'me').map(p => p.id)
const settled = () => vi.waitFor(() => expect(store.isSending(storyId)).toBe(false))

describe('SentComments', () => {
	it('shows and counts a comment before it is saved, then has the copy the server saved', async () => {
		post(comment('a'), 3)
		expect(states()).toEqual(['a sending'])
		expect(store.countOf(storyId)).toBe(3)
		expect(stored()).toEqual(['a'])

		const saved = { ...comment('a'), createdAt: new Date(5) }
		answers.get('a')?.answer({ success: true, comments: [comment('x'), comment('y'), comment('agent'), saved] })
		await settled()
		expect(store.list()).toMatchObject([{ state: 'saved', comment: saved, count: 4 }])
		expect(stored()).toEqual([])
	})

	it('sends them one after another, so they are saved in order; another story does not wait', async () => {
		post(comment('a'), 1)
		post(comment('b'), 2)
		post(comment('c'), 1, 'elsewhere')
		expect(asked).toEqual(['a', 'c'])
		answers.get('a')?.answer({ success: true, comments: [comment('a')] })
		await vi.waitFor(() => expect(asked).toEqual(['a', 'c', 'b']))
		expect(store.countOf(storyId)).toBe(2)
		answers.get('b')?.answer({ success: true, comments: [comment('a'), comment('b')] })
		await settled()
		expect(states()).toEqual(['a saved', 'b saved', 'c sending'])
	})

	it.each([
		['refused', 'Story not found', () => answers.get('a')?.answer({ error: 'Story not found' })],
		['dropped', 'Not saved', () => answers.get('a')?.drop()],
	])('a %s one comes back with those behind it, unsent and still stored', async (_, error, end) => {
		post(comment('a'), 1)
		post(comment('b'), 2)
		end()
		await settled()
		expect(store.list()).toMatchObject([
			{ state: 'failed', error },
			{ state: 'failed', error },
		])
		expect(asked).toEqual(['a'])
		expect(store.countOf(storyId)).toBe(0)
		expect(stored().sort()).toEqual(['a', 'b'])

		store.forget(['a', 'b'])
		post(comment('d'), 1)
		expect(asked).toEqual(['a', 'd'])
	})

	it('comes back when its request ends without an answer, as on a redirect', async () => {
		store.post({ storyId, userId: 'me', comment: comment('a'), count: 1 }, () => Promise.resolve())
		await settled()
		expect(store.list()).toMatchObject([{ state: 'failed', error: 'Not saved' }])
	})

	it('knows its comment by its text when an older server gave it another id', async () => {
		post(comment('a', 'Same words'), 2)
		answers.get('a')?.answer({ success: true, comments: [comment('old', 'Same words'), comment('theirs', 'Same words')] })
		await settled()
		expect(store.list().map(c => c.comment.id)).toEqual(['theirs'])
	})
})
