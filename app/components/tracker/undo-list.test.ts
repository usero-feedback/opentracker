import { describe, expect, it, vi } from 'vitest'
import { UNDO_MAX, type UndoStep } from '~/utils/undo'
import { UndoList, type UndoAnswer } from './undo-list'

const step = (id: string, storyId = `story-${id}`): UndoStep => ({
	id,
	projectId: 'p',
	storyId,
	number: 1,
	title: id,
	from: 'delivered',
	to: 'accepted',
})

function setup(answer: (step: UndoStep) => UndoAnswer | Promise<UndoAnswer> = () => null, settled = () => Promise.resolve()) {
	const send = vi.fn(async (s: UndoStep) => answer(s))
	const list = new UndoList({ send, settled })
	return { list, sent: () => send.mock.calls.map(([s]) => s.id), left: () => list.read().steps.map(s => s.id) }
}

describe('UndoList', () => {
	it('undoes the newest first, then the one before, and nothing when none is left', async () => {
		const { list, sent, left } = setup()
		for (const id of ['a', 'b']) list.add(step(id))
		expect(left()).toEqual(['b', 'a'])
		await list.undo()
		expect(left()).toEqual(['a'])
		await list.undo()
		await list.undo()
		expect(sent()).toEqual(['b', 'a'])
		expect(list.read()).toEqual({ steps: [], pending: null, refused: null })
	})

	it('keeps the newest few', () => {
		const { list, left } = setup()
		for (let i = 0; i < UNDO_MAX + 3; i++) list.add(step(String(i)))
		expect(left()).toHaveLength(UNDO_MAX)
		expect(left()[0]).toBe(String(UNDO_MAX + 2))
	})

	it('undoes one by its id, and ignores one that is gone', async () => {
		const { list, sent, left } = setup()
		for (const id of ['a', 'b', 'c']) list.add(step(id))
		await list.undo('a')
		await list.undo('a')
		expect(sent()).toEqual(['a'])
		expect(left()).toEqual(['c', 'b'])
	})

	it('sends quick presses one at a time, and shows which is on its way', async () => {
		let answer: (value: UndoAnswer) => void = () => {}
		const { list, sent } = setup(() => new Promise(resolve => (answer = resolve)))
		for (const id of ['a', 'b']) list.add(step(id))
		const both = [list.undo(), list.undo()]
		await vi.waitFor(() => expect(list.read().pending?.id).toBe('b'))
		expect(sent()).toEqual(['b'])
		answer(null)
		await vi.waitFor(() => expect(sent()).toEqual(['b', 'a']))
		answer(null)
		await Promise.all(both)
		expect(list.read().pending).toBeNull()
	})

	it('waits for a save on its way, and then undoes that one', async () => {
		let settle = () => {}
		const settled = new Promise<void>(resolve => (settle = resolve))
		const { list, sent } = setup(undefined, () => settled)
		list.add(step('old'))
		const undone = list.undo()
		list.add(step('just accepted'))
		settle()
		await undone
		expect(sent()).toEqual(['just accepted'])
	})

	it('drops a refused one with what was done to that story before it, and says why until the next change', async () => {
		const { list, left, sent } = setup(() => 'It has changed.')
		for (const s of [step('a', 's'), step('other'), step('b', 's'), step('c', 's')]) list.add(s)
		await Promise.all([list.undo('b'), list.undo()])
		expect(sent()).toEqual(['b'])
		expect(left()).toEqual(['c', 'other'])
		expect(list.read().refused).toMatchObject({ step: { id: 'b' }, reason: 'It has changed.' })
		list.add(step('d'))
		expect(list.read().refused).toBeNull()
	})

	it('never passes an older one off as the newest after a change that may have landed unheard', async () => {
		const { list, sent, left } = setup()
		for (const id of ['a', 'b']) list.add(step(id))
		list.doubt()
		await list.undo()
		expect(sent()).toEqual([])
		list.add(step('c'))
		await list.undo()
		await list.undo()
		expect(sent()).toEqual(['c'])
		expect(left()).toEqual([])
		// Its own message still can, once
		await list.undo('a')
		await list.undo('a')
		expect(sent()).toEqual(['c', 'a'])
	})

	it.each([
		['never answered', async () => undefined],
		['threw', () => Promise.reject(new Error('offline'))],
	])('keeps one whose undo %s, to try again', async (_, answer) => {
		const { list, left, sent } = setup(answer)
		for (const id of ['a', 'b']) list.add(step(id))
		await Promise.all([list.undo(), list.undo()])
		expect(sent()).toEqual(['b'])
		expect(left()).toEqual(['b', 'a'])
		await list.undo()
		expect(sent()).toEqual(['b', 'b'])
	})
})
