import { describe, expect, it } from 'vitest'
import { needsBoardLoad, readBoardUrl, viewForStory, withDoneLimit, withEpic, withQuery, withStory, withView } from './board-url'

describe('readBoardUrl', () => {
	it('reads the view, epic and story, and falls back to the board', () => {
		expect(readBoardUrl('')).toEqual({ view: 'current', epicId: null, story: null, query: '', doneLimit: 200 })
		expect(readBoardUrl('?view=done&story=7&show=600')).toEqual({
			view: 'done',
			epicId: null,
			story: { number: 7 },
			query: '',
			doneLimit: 600,
		})
		expect(readBoardUrl('?epic=e1')).toMatchObject({ view: 'epics', epicId: 'e1' })
		expect(readBoardUrl('?view=nonsense').view).toBe('current')
	})

	it('reads a search as typed, unless a story is open over it', () => {
		expect(readBoardUrl('?view=done&q=+label%3Abilling+%2250%25%22+')).toMatchObject({
			view: 'done',
			query: 'label:billing "50%"',
		})
		expect(readBoardUrl('?q=card&story=7').query).toBe('')
		// Half an emoji can't be sent to the server and come back the same
		expect(readBoardUrl(`?q=${'x'.repeat(499)}😀`).query).toBe('x'.repeat(499))
		expect(readBoardUrl(`?q=${'a '.repeat(5000)}`).query).toBe('a '.repeat(250).trim())
	})
})

describe('moving around', () => {
	it('opens and closes a story without touching the rest', () => {
		expect(withStory('?view=done', 7)).toBe('?view=done&story=7')
		expect(withStory('?view=done&story=7', null)).toBe('?view=done')
		expect(withStory('?story=7', null)).toBe('')
	})

	it('searches over the view it began on, and a story, view or epic ends the search', () => {
		expect(withQuery('?view=done&story=7', 'label:"a b"')).toBe('?view=done&q=label%3A%22a+b%22')
		expect(withQuery('?view=done&q=card', '')).toBe('?view=done')
		expect(withStory('?q=card', 7)).toBe('?story=7')
		expect(withView('?q=card', 'icebox')).toBe('?view=icebox')
		expect(withEpic('?q=card', 'e1')).toBe('?epic=e1')
	})

	it('leaves the open story and epic behind on another view', () => {
		expect(withView('?epic=e1&story=7', 'icebox')).toBe('?view=icebox')
		expect(withView('?view=done&story=7', 'current')).toBe('')
		expect(withEpic('?view=epics&story=7', 'e1')).toBe('?epic=e1')
		expect(withEpic('?epic=e1', null)).toBe('?view=epics')
	})
})

describe('how much of Done shows', () => {
	it('stays while a story or search is open, and goes with the view', () => {
		expect(withDoneLimit('?view=done&story=7', 400)).toBe('?view=done&story=7&show=400')
		expect(withStory('?view=done&show=400', 7)).toBe('?view=done&show=400&story=7')
		expect(withView('?view=done&show=400&q=card', 'done')).toBe('?view=done&show=400')
		expect(withView('?view=done&show=400', 'icebox')).toBe('?view=icebox')
		expect(withEpic('?view=done&show=400', 'e1')).toBe('?epic=e1')
	})
})

describe('viewForStory', () => {
	const on = (search: string, state: 'accepted' | 'started' | 'unscheduled' | 'closed', inEpic = false) =>
		viewForStory(readBoardUrl(search), { state }, inEpic)

	it('sends a link to where its story is now', () => {
		expect(on('', 'started')).toBe('current')
		expect(on('', 'unscheduled')).toBe('current')
		expect(on('', 'accepted')).toBe('done')
		expect(on('?view=done', 'started')).toBe('current')
		expect(on('?view=icebox', 'started')).toBe('current')
		expect(on('?view=mine', 'started')).toBe('current')
		// In no list, not even its epic's
		expect(on('?view=done', 'closed')).toBe('current')
		expect(on('?epic=e1', 'closed', true)).toBe('current')
	})

	it('keeps the link’s own view when the story is in it', () => {
		expect(on('?view=icebox', 'unscheduled')).toBe('icebox')
		expect(on('?epic=e1', 'accepted', true)).toBe('epics')
		expect(on('?epic=e1', 'started', false)).toBe('current')
	})
})

describe('needsBoardLoad', () => {
	const needs = (from: string, to: string, loaded = [7]) =>
		needsBoardLoad(new URL(`https://x.test/tracker/p1${from}`), new URL(`https://x.test/tracker/p1${to}`), param =>
			'number' in param ? loaded.includes(param.number) : false,
		)

	it('opens, closes and switches without a load', () => {
		expect(needs('', '?story=7')).toBe(false)
		expect(needs('?story=7', '')).toBe(false)
		expect(needs('?view=done', '?view=icebox')).toBe(false)
		expect(needs('?view=done', '?view=done&story=7')).toBe(false)
	})

	it('loads Epics for a patched board, whose progress is from before its patches, and nothing else more', () => {
		const at = (search: string) => new URL(`https://x.test/tracker/p1${search}`)
		const needsPatched = (from: string, to: string) => needsBoardLoad(at(from), at(to), () => true, true)
		expect(needs('', '?view=epics')).toBe(false)
		expect(needsPatched('', '?view=epics')).toBe(true)
		expect(needsPatched('', '?view=icebox')).toBe(false)
		expect(needsPatched('', '?story=7')).toBe(false)
	})

	it('loads for Done, an epic, or a story the board doesn’t have', () => {
		expect(needs('', '?view=done')).toBe(true)
		expect(needs('?epic=e1', '?epic=e2')).toBe(true)
		expect(needs('', '?story=8')).toBe(true)
		expect(needs('?view=done', '?view=done&show=400')).toBe(true)
		expect(needs('?view=done&show=400', '?view=done')).toBe(false)
	})
})
