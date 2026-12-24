import { describe, expect, it } from 'vitest'
import { readMoves, sealedMoves, storeMoves, UNDO_MAX, undoStepText, withMove, type StoryMoveRecord } from './undo'

const move = (id: string, position = 1): StoryMoveRecord => ({
	id,
	by: 'ann',
	to: 'accepted',
	at: new Date('2026-12-24T10:00:00Z'),
	before: {
		state: 'delivered',
		position,
		iteration: null,
		acceptedAt: null,
		startedAt: new Date('2026-12-20T10:00:00.123Z'),
		startedByKeyId: 'key',
		finishedAt: null,
	},
})

describe('stored moves', () => {
	it('come back as they went in, the newest few', () => {
		const moves = Array.from({ length: UNDO_MAX + 2 }, (_, i) => move(String(i), i + 0.1 + 0.2))
		expect(readMoves(storeMoves(moves))).toEqual(moves.slice(0, UNDO_MAX))
		expect(storeMoves([])).toBeNull()
	})

	it('are none for nothing, a sealed story, or anything this version cannot read', () => {
		const later = JSON.stringify([{ ...move('a'), to: 'parked' }])
		for (const stored of [null, sealedMoves(), 'junk', '{}', later]) expect(readMoves(stored)).toEqual([])
		expect(sealedMoves()).not.toBe(sealedMoves())
	})

	it('count several writes of one change as one, from before the first', () => {
		const first = storeMoves(withMove(storeMoves([move('old')]), move('new', 5)))
		const both = withMove(first, { ...move('new', 6), to: 'started' })
		expect(both.map(m => m.id)).toEqual(['new', 'old'])
		expect(both[0]).toMatchObject({ to: 'started', before: { position: 5 } })
	})
})

describe('undoStepText', () => {
	it('says what was done', () => {
		expect(undoStepText({ from: 'delivered', to: 'accepted' })).toBe('Accepted')
		expect(undoStepText({ from: 'closed', to: 'unscheduled' })).toBe('Reopened')
		expect(undoStepText({ from: 'unscheduled', to: 'unstarted' })).toBe('Moved to the backlog')
		expect(undoStepText({ from: 'started', to: 'started' })).toBe('Moved')
	})
})
