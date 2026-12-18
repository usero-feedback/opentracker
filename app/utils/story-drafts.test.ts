import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	afterSending,
	clearDraft,
	clearSavedDraft,
	isOvertaken,
	isSettled,
	isSpent,
	markSent,
	readDraft,
	releaseDrafts,
	savedVersion,
	writeDraft,
	type Draft,
} from './story-drafts'

const draft = (text: string, base: string, sent: string[] = []): Draft => ({ text, base, sent })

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

describe('savedVersion', () => {
	it('prefers the latest version that matches', () => {
		expect(savedVersion('description', ['- [ ] a', '- [x] a'], '- [x] a')).toBe('- [x] a')
		expect(savedVersion('title', ['Pay'], 'Other')).toBeUndefined()
	})
})

describe('isSettled', () => {
	it('is true once the draft is saved or was undone', () => {
		expect(isSettled('title', draft('New ', 'Old'), 'New')).toBe(true)
		expect(isSettled('title', draft('Old', 'Old'), 'Theirs')).toBe(true)
		expect(isSettled('title', draft('New', 'Old'), 'Old')).toBe(false)
	})

	it('counts a saved description with a task ticked since, but never drops a tick typed by hand', () => {
		expect(isSettled('description', draft('- [ ] a\nb', '- [ ] a', ['- [ ] a\nb']), '- [x] a\nb')).toBe(true)
		expect(isSettled('description', draft('- [x] a', '- [ ] a', ['- [x] a']), '- [ ] a')).toBe(false)
	})
})

describe('isSpent', () => {
	const left = { ...draft('New', 'Old', ['New']), leftAt: 'monday' }

	it('drops a draft sent as the page closed once the story has moved on, so a revert is never undone', () => {
		expect(isSpent('title', left, 'Old', 'tuesday')).toBe(true)
	})

	it('keeps it while the story is unchanged, when it was never sent that way, or over someone else’s text', () => {
		expect(isSpent('title', left, 'Old', 'monday')).toBe(false)
		expect(isSpent('title', draft('New', 'Old', ['New']), 'Old', 'tuesday')).toBe(false)
		expect(isSpent('title', left, 'Theirs', 'tuesday')).toBe(false)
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
		writeDraft('s1', 'title', 'me', { ...draft('New', 'Old', ['New']), leftAt: 'monday' })
		expect(readDraft('s1', 'title', 'me')?.leftAt).toBe('monday')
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

	it('forgets a draft once the save that carried it lands, unless more was typed', () => {
		writeDraft('s1', 'title', 'me', draft('New ', 'Old'))
		clearSavedDraft({ type: 'update', storyId: 's1', title: 'New', baseTitle: 'Old', sent: [] })
		expect(readDraft('s1', 'title', 'me')).toBeNull()

		writeDraft('s1', 'comment', 'me', draft('Sent, and more', ''))
		clearSavedDraft({ type: 'addComment', storyId: 's1', content: 'Sent' })
		expect(readDraft('s1', 'comment', 'me')).toEqual(draft('Sent, and more', ''))

		clearSavedDraft({ type: 'transition', storyId: 's1', action: 'start' })
		expect(readDraft('s1', 'comment', 'me')).not.toBeNull()
	})
})
