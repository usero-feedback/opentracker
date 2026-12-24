import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	afterSending,
	clearDraft,
	clearSavedDraft,
	commentsIn,
	isMoot,
	isOvertaken,
	markSent,
	onReopen,
	readDraft,
	readPosts,
	releaseDrafts,
	savedVersion,
	withoutPost,
	writeDraft,
	type Draft,
} from './story-drafts'

const draft = (text: string, base: string, sent: string[] = []): Draft => ({ text, base, sent, since: 'monday', held: false })

describe('isOvertaken', () => {
	it('is false while the saved text is the one the typing started from', () => {
		expect(isOvertaken('title', draft('Pay by card', 'Pay'), 'Pay')).toBe(false)
	})

	it('is true once someone else has saved something different', () => {
		expect(isOvertaken('title', draft('Pay by card', 'Pay'), 'Pay by bank')).toBe(true)
		expect(isOvertaken('description', draft('Mine', ''), 'Theirs')).toBe(true)
	})

	it('knows its own saves, confirmed or not', () => {
		expect(isOvertaken('description', draft('One two three', 'One', ['One two']), 'One two')).toBe(false)
		expect(isOvertaken('title', draft('Pay by card ', 'Pay'), 'Pay by card')).toBe(false)
	})

	it('lets task ticks through, because a save keeps them', () => {
		const typed = draft('- [ ] alpha\nNotes', '- [ ] alpha')
		expect(isOvertaken('description', typed, '- [x] alpha')).toBe(false)
		expect(isOvertaken('description', typed, '- [x] alpha, reworded')).toBe(true)
	})

	it('has nothing to protect when the typing was undone', () => {
		expect(isOvertaken('title', draft('Pay', 'Pay'), 'Pay by bank')).toBe(false)
	})
})

describe('isMoot', () => {
	it('is an undo of text someone else has replaced, not one that still has our own save to undo', () => {
		const undone = draft('Pay', 'Pay', ['Pay by card'])
		expect(isMoot('title', undone, 'Pay by bank')).toBe(true)
		expect(isMoot('title', undone, 'Pay by card')).toBe(false)
		expect(isMoot('title', undone, 'Pay')).toBe(false)
		expect(isMoot('title', draft('Pay by cash', 'Pay', ['Pay by card']), 'Pay by bank')).toBe(false)
	})
})

describe('savedVersion', () => {
	it('prefers the latest version that matches', () => {
		expect(savedVersion('description', ['- [ ] a', '- [x] a'], '- [x] a')).toBe('- [x] a')
		expect(savedVersion('title', ['Pay'], 'Other')).toBeUndefined()
	})
})

describe('onReopen', () => {
	const typed = draft('Mine', 'Agreed', ['Mine'])

	it('clears a draft that is what is saved', () => {
		expect(onReopen('title', draft('Mine ', 'Agreed'), 'Mine', 'tuesday')).toBe('clear')
	})

	it('clears an undo of text someone else has replaced, unless it was already asked about', () => {
		const undone = draft('Agreed', 'Agreed', ['Mine'])
		expect(onReopen('title', undone, 'Theirs', 'tuesday')).toBe('clear')
		expect(onReopen('title', undone, 'Mine', 'tuesday')).toBe('ask')
		expect(onReopen('title', { ...undone, held: true }, 'Theirs', 'tuesday')).toBe('ask')
	})

	it('resumes while nothing about the story has changed, sent or not', () => {
		expect(onReopen('title', typed, 'Agreed', 'monday')).toBe('resume')
		expect(onReopen('title', draft('Mine', 'Agreed'), 'Agreed', 'monday')).toBe('resume')
	})

	it('asks when a teammate reverted the text a closing page had saved', () => {
		expect(onReopen('description', draft('Mine', 'Agreed'), 'Agreed', 'tuesday')).toBe('ask')
	})

	it('asks, and never drops the only copy, when the closing save failed and something else changed', () => {
		// The points changed, say; the text is still the one the typing started from
		expect(onReopen('description', typed, 'Agreed', 'tuesday')).toBe('ask')
	})

	it('asks for a tab killed while hidden: its save was sent and nobody heard how it went', () => {
		const killed = markSent(draft('Mine', 'Agreed'))
		expect(onReopen('description', killed, 'Agreed', 'wednesday')).toBe('ask')
		expect(onReopen('description', killed, 'Mine', 'tuesday')).toBe('clear')
	})

	it('keeps asking until someone picks', () => {
		expect(onReopen('title', { ...typed, held: true }, 'Agreed', 'monday')).toBe('ask')
	})
})

describe('markSent', () => {
	it('remembers each version once, and only the last few', () => {
		const once = markSent(draft('a', ''))
		expect(once.sent).toEqual(['a'])
		expect(markSent(once)).toBe(once)
		const many = [...'bcdefg'].reduce((d, text) => markSent({ ...d, text }), once)
		expect(many.sent).toEqual(['c', 'd', 'e', 'f', 'g'])
	})
})

describe('afterSending', () => {
	it('empties the box, or keeps what was typed after the sent comment', () => {
		expect(afterSending(' Looks good ', 'Looks good')).toBe('')
		expect(afterSending('Looks good\n\nOne more thing', 'Looks good')).toBe('One more thing')
		expect(afterSending('Rewritten', 'Looks good')).toBe('Rewritten')
	})
})

describe('stored drafts', () => {
	const store = new Map<string, string>()
	const storage = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => void store.set(key, value),
		removeItem: (key: string) => void store.delete(key),
		key: (i: number) => [...store.keys()][i] ?? null,
		get length() {
			return store.size
		},
	}
	beforeEach(() => {
		store.clear()
		vi.stubGlobal('localStorage', storage)
	})
	afterEach(() => {
		for (const field of ['title', 'description', 'comment'] as const) clearDraft('s1', field, 'me')
		vi.unstubAllGlobals()
	})

	it('keeps one draft per story and field, for the person who typed it', () => {
		writeDraft('s1', 'title', 'me', draft('New', 'Old'))
		writeDraft('s1', 'comment', 'me', draft('Half a thought', ''))
		expect(readDraft('s1', 'title', 'me')).toEqual(draft('New', 'Old'))
		expect(readDraft('s1', 'comment', 'me')).toEqual(draft('Half a thought', ''))
		expect(readDraft('s2', 'title', 'me')).toBeNull()
		// Another account on the same browser neither sees it nor overwrites it
		expect(readDraft('s1', 'title', 'you')).toBeNull()
		writeDraft('s1', 'title', 'you', draft('Yours', 'Old'))
		expect(readDraft('s1', 'title', 'me')).toEqual(draft('New', 'Old'))
		clearDraft('s1', 'title', 'me')
		expect(readDraft('s1', 'title', 'me')).toBeNull()
		expect(readDraft('s1', 'title', 'you')).toEqual(draft('Yours', 'Old'))
		clearDraft('s1', 'title', 'you')
	})

	it('leaves a draft alone while another tab is typing it, and picks it up once that tab has gone', () => {
		writeDraft('s1', 'title', 'me', draft('New', 'Old'))
		const key = 'draft:me:s1:title'
		const typedElsewhere = (at: number) => store.set(key, JSON.stringify({ ...draft('Theirs', 'Old'), tab: 'other tab', at }))
		typedElsewhere(Date.now())
		expect(readDraft('s1', 'title', 'me')).toBeNull()
		clearDraft('s1', 'title', 'me')
		expect(store.has(key)).toBe(true)
		typedElsewhere(Date.now() - 61_000)
		expect(readDraft('s1', 'title', 'me')?.text).toBe('Theirs')
	})

	it('lets go of its drafts when the page goes', () => {
		writeDraft('s1', 'title', 'me', draft('New', 'Old'))
		releaseDrafts({ type: 'pagehide' })
		expect(store.get('draft:me:s1:title')).toContain('"tab":null')
		releaseDrafts({ type: 'pageshow' })
		writeDraft('s1', 'title', 'me', draft('Newer', 'Old'))
		expect(store.get('draft:me:s1:title')).not.toContain('"tab":null')
	})

	it('still holds the text when the browser refuses to store it', () => {
		vi.stubGlobal('localStorage', {
			...storage,
			setItem: () => {
				throw new Error('QuotaExceededError')
			},
		})
		writeDraft('s1', 'description', 'me', draft('Long', ''))
		expect(readDraft('s1', 'description', 'me')).toEqual(draft('Long', ''))
	})

	it('ignores anything it did not write', () => {
		store.set('draft:me:s1:title', '{"text":1}')
		expect(readDraft('s1', 'title', 'me')).toBeNull()
		store.set('draft:me:s1:title', 'not json')
		expect(readDraft('s1', 'title', 'me')).toBeNull()
	})

	it('lists the comments sent from a story, oldest first, for whoever sent them', () => {
		writeDraft('s1', 'comment', 'me', draft('Typing', ''))
		writeDraft('s1', 'post:b', 'me', { ...draft('First', ''), held: true })
		writeDraft('s1', 'post:a', 'me', draft('Second', ''))
		writeDraft('s2', 'post:c', 'me', draft('Another story', ''))
		writeDraft('s1', 'post:d', 'you', draft('Another person', ''))
		expect(readPosts('s1', 'me')).toMatchObject([
			{ id: 'b', text: 'First', held: true },
			{ id: 'a', text: 'Second', held: false },
		])
		clearDraft('s1', 'post:b', 'me')
		expect(readPosts('s1', 'me').map(p => p.id)).toEqual(['a'])
	})

	it('forgets a draft once the save that carried it lands, unless more was typed', () => {
		writeDraft('s1', 'title', 'me', draft('New ', 'Old'))
		clearSavedDraft({ type: 'update', storyId: 's1', title: 'New', baseTitle: 'Old', sent: [] })
		expect(readDraft('s1', 'title', 'me')).toBeNull()

		writeDraft('s1', 'comment', 'me', draft('Sent, and more', ''))
		clearSavedDraft({ type: 'close', storyId: 's1', content: 'Sent' })
		expect(readDraft('s1', 'comment', 'me')).toEqual(draft('Sent, and more', ''))

		clearSavedDraft({ type: 'close', storyId: 's1', content: '' })
		expect(readDraft('s1', 'comment', 'me')).not.toBeNull()
		clearSavedDraft({ type: 'close', storyId: 's1', content: 'Sent, and more' })
		expect(readDraft('s1', 'comment', 'me')).toBeNull()

		writeDraft('s1', 'post:a', 'me', draft('One', ''))
		writeDraft('s1', 'post:b', 'me', draft('Another one', ''))
		clearSavedDraft({ type: 'close', storyId: 's1', content: 'One', comments: [{ id: 'a', content: 'One' }] })
		expect(readPosts('s1', 'me').map(p => p.id)).toEqual(['b'])
		writeDraft('s1', 'comment', 'me', draft('Another', ''))

		writeDraft('s1', 'blocker', 'me', draft('Keys', ''))
		clearSavedDraft({ type: 'setBlocked', storyId: 's1', reason: 'Other' })
		expect(readDraft('s1', 'blocker', 'me')).not.toBeNull()
		clearSavedDraft({ type: 'setBlocked', storyId: 's1', reason: 'Keys' })
		expect(readDraft('s1', 'blocker', 'me')).toBeNull()
		writeDraft('s1', 'note', 'me', draft('', 'Keys'))
		clearSavedDraft({ type: 'setBlocked', storyId: 's1', reason: null })
		expect(readDraft('s1', 'note', 'me')).toBeNull()

		clearSavedDraft({ type: 'transition', storyId: 's1', action: 'start' })
		expect(readDraft('s1', 'comment', 'me')).not.toBeNull()
	})
})

describe('withoutPost', () => {
	it('takes a comment that was saved after all out of the box, and leaves what was typed since', () => {
		expect(withoutPost('Yes', 'Yes')).toBe('')
		expect(withoutPost('Yes\n\nAnd another thing', 'Yes')).toBe('And another thing')
	})

	it('finds it below something else too', () => {
		expect(withoutPost('Before\n\nYes\n\nAfter', 'Yes')).toBe('Before\n\nAfter')
	})

	it('leaves a box where it has been changed', () => {
		expect(withoutPost('Yes, but later', 'Yes')).toBe('Yes, but later')
		expect(withoutPost('No', 'Yes')).toBe('No')
	})
})

describe('commentsIn', () => {
	const one = { id: 'one', text: 'One' }
	const two = { id: 'two', text: 'Two\n\nwith two parts' }

	it('is the box as one comment when nothing came back to it', () => {
		expect(commentsIn(' Hello ', [])).toEqual([{ id: expect.any(String), content: 'Hello' }])
		expect(commentsIn(' ', [one])).toEqual([])
	})

	it('keeps those that came back apart, under their ids, and the rest after them', () => {
		expect(commentsIn(`One\n\n${two.text}\n\nTyped since`, [two, one])).toEqual([
			{ id: 'one', content: 'One' },
			{ id: 'two', content: two.text },
			{ id: expect.stringMatching(/.{36}/), content: 'Typed since' },
		])
		expect(commentsIn('One', [one])).toEqual([{ id: 'one', content: 'One' }])
	})

	it('gives one that was changed an id of its own', () => {
		expect(commentsIn('One more', [one])).toEqual([{ id: expect.stringMatching(/.{36}/), content: 'One more' }])
	})
})
