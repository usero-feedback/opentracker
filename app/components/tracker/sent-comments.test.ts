import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from '~/hooks/use-toast'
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
	vi.mocked(toast).mockClear()
	store = new SentComments()
	asked = []
	answers = new Map()
	storyId = `story-${stories++}`
})

/** Posts it as the comment box does, through the board's own save. */
function post(sent: Comment, count: number, on = storyId) {
	const { id } = sent
	store.post({ projectId: 'p', storyId: on, storyNumber: 7, userId: 'me', comment: sent, count }, async json => {
		asked.push(id)
		const body = jsonToFormData(json)
		await runBoardAction(
			new Request('http://localhost/tracker/p', { method: 'POST', body }),
			() => new Promise((answer, reject) => answers.set(id, { answer, drop: () => reject(new TypeError('Failed to fetch')) })),
		)
	})
}
const states = () => store.list().map(c => `${c.comment.id} ${c.state}`)
const shown = () => vi.mocked(toast).mock.calls.map(([props]) => props.description)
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
		['refused', 'Only members can', () => answers.get('a')?.answer({ error: 'Only members can' })],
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
		expect(store.errorOf(storyId)).toBe(error)
		expect(shown()).toEqual(['Your comment on TR-7 was not saved.'])
		expect(stored().sort()).toEqual(['a', 'b'])

		store.forget(['a', 'b'])
		post(comment('d'), 1)
		expect(asked).toEqual(['a', 'd'])
	})

	it('comes back when its request ends without an answer, as on a redirect', async () => {
		store.post({ projectId: 'p', storyId, storyNumber: 7, userId: 'me', comment: comment('a'), count: 1 }, () =>
			Promise.resolve(),
		)
		await settled()
		expect(store.list()).toMatchObject([{ state: 'failed', error: 'Not saved' }])
	})

	it('knows its comment by its text when an older server gave it another id', async () => {
		post(comment('a', 'Same words'), 2)
		answers.get('a')?.answer({ success: true, comments: [comment('old', 'Same words'), comment('theirs', 'Same words')] })
		await settled()
		expect(store.list().map(c => c.comment.id)).toEqual(['theirs'])
	})

	it('is set apart when its story is gone, as no box can take it back', async () => {
		post(comment('a'), 1)
		answers.get('a')?.answer({ error: 'Story not found' })
		await settled()
		expect(states()).toEqual(['a lost'])
		expect(store.errorOf(storyId)).toBeNull()
		expect(store.countOf(storyId)).toBe(0)
	})
})

describe('SentComments when the person or the page goes', () => {
	const posted: { url: string; json: unknown; keepalive?: boolean }[] = []
	let page: EventTarget
	let reply: () => Promise<Response>
	const confirm = vi.fn()

	beforeEach(() => {
		posted.length = 0
		page = new EventTarget()
		reply = async () => new Response()
		confirm.mockReset()
		vi.stubGlobal('window', page)
		vi.stubGlobal('confirm', confirm)
		vi.stubGlobal('fetch', (url: string, { body, keepalive }: { body: URLSearchParams; keepalive?: boolean }) => {
			posted.push({ url, json: JSON.parse(body.get('json') ?? ''), keepalive })
			return reply()
		})
	})
	afterEach(() => {
		vi.useRealTimers()
		vi.unstubAllGlobals()
	})
	const asks = () => !page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
	const rest = (last: string, before: string[]) => ({
		url: '/tracker/p.data',
		json: {
			type: 'addComment',
			storyId,
			author: 'me',
			id: last,
			content: last,
			before: before.map(id => ({ id, content: id })),
		},
	})

	it('a closing page asks, then sends all that is unsaved in one request, in order', async () => {
		expect(asks()).toBe(false)
		post(comment('a'), 1)
		post(comment('b'), 2)
		post(comment('c'), 3)
		expect(asks()).toBe(true)
		// WebKit can close a tab without a pagehide, and a phone never asks
		expect(posted).toEqual([{ ...rest('c', ['a', 'b']), keepalive: true }])
		page.dispatchEvent(new Event('pagehide'))
		expect(posted).toEqual([posted[0], posted[0]])
		// Not known to be saved, so still there for the next page to check
		expect(stored().sort()).toEqual(['a', 'b', 'c'])
	})

	it('a page with everything saved closes quietly', async () => {
		post(comment('a'), 1)
		answers.get('a')?.answer({ success: true, comments: [comment('a')] })
		await settled()
		expect(asks()).toBe(false)
		page.dispatchEvent(new Event('pagehide'))
		expect(posted).toEqual([])
	})

	it('logging out saves what is unsaved first, and leaves nothing behind', async () => {
		post(comment('a'), 1)
		post(comment('b'), 2)
		expect(await store.leave()).toBe(true)
		expect(posted).toMatchObject([rest('b', ['a'])])
		expect(confirm).not.toHaveBeenCalled()
		expect(store.list()).toEqual([])
		expect(stored()).toEqual([])
		// The hanging one answers late: nothing more is sent, and nobody is told
		answers.get('a')?.answer({ error: 'Not saved' })
		await new Promise(resolve => setTimeout(resolve, 10))
		expect(asked).toEqual(['a'])
		expect(shown()).toEqual([])
	})

	it('logging out asks when it can not save them', async () => {
		reply = async () => new Response(null, { status: 503 })
		post(comment('a'), 1)
		confirm.mockReturnValueOnce(false)
		expect(await store.leave()).toBe(false)
		expect(states()).toEqual(['a sending'])
		confirm.mockReturnValueOnce(true)
		expect(await store.leave()).toBe(true)
		expect(stored()).toEqual([])
	})

	it('logging out waits three seconds, no longer', async () => {
		vi.useFakeTimers()
		reply = () => new Promise(() => {})
		confirm.mockReturnValueOnce(true)
		post(comment('a'), 1)
		const left = store.leave()
		await vi.advanceTimersByTimeAsync(2_900)
		expect(confirm).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(200)
		expect(await left).toBe(true)
	})

	it("someone else logging in neither sends nor waits for the last person's", async () => {
		post(comment('a'), 1)
		post(comment('b'), 2)
		store.signedInAs('you')
		expect(store.list()).toEqual([])
		expect(asks()).toBe(false)
		const sent: unknown[] = []
		store.post({ projectId: 'p', storyId, storyNumber: 7, userId: 'you', comment: comment('y'), count: 1 }, json => {
			sent.push(json)
			return new Promise(() => {})
		})
		answers.get('a')?.answer({ error: 'Not saved' })
		await new Promise(done => setTimeout(done, 10))
		expect(asked).toEqual(['a'])
		expect(sent).toEqual([{ type: 'addComment', id: 'y', storyId, content: 'y', author: 'you' }])
		expect(states()).toEqual(['y sending'])
		// The first person's text is theirs to come back to
		expect(stored().sort()).toEqual(['a', 'b'])
	})
})
