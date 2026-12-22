import { describe, expect, it } from 'vitest'
import {
	appendPosition,
	applyDrop,
	compareCurrentOrder,
	comparePosition,
	dropLanding,
	dropSlot,
	dropSpot,
	endPosition,
	fittingSlots,
	MIN_GAP,
	sameColumnPlacement,
	spreadBelow,
	transitionPosition,
	type DropPlacement,
	type Ordered,
} from './story-position'
import type { StoryState } from './tracker-db.server'

const col = (...stories: Array<[string, number, StoryState?]>) =>
	stories.map(([id, position, state]) => ({ id, position, state: state ?? ('unstarted' as const) }))

// Sort by position and read back the ids, the way the board renders a column
const order = (stories: Array<{ id: string; position: number }>) =>
	[...stories].sort((a, b) => a.position - b.position).map(s => s.id)

describe('a drop on a list that has changed since', () => {
	// Each card's position is its place in the alphabet, unless it was moved
	const list = (ids: string, moved: Record<string, number> = {}) =>
		[...ids].map(id => ({ id, position: moved[id] ?? id.charCodeAt(0) - 97 }))
	// The order once x lands in the spot, or null when it stays put
	const land = (now: string, above: string, below: string, moved: Record<string, number> = {}) => {
		const at = ((list(above[0] ?? 'a')[0]?.position ?? 0) + (list(below[0] ?? 'z')[0]?.position ?? 0)) / 2
		const slot = dropSlot(list(now, moved), 'x', { above: [...above], below: [...below], at })
		if (slot === null) return null
		const others = now.replace('x', '')
		return `${others.slice(0, slot)}x${others.slice(slot)}`
	}

	it('remembers what stood around it in its own group, nearest first', () => {
		const column = col(['w', 9, 'started'], ...[...'abcdefgh'].map((id, i): [string, number] => [id, i]))
		expect(dropSpot(column, 'h', 'unstarted', 'g', 'before')).toEqual({ above: [...'fedcb'], below: ['g'], at: 5.5 })
		expect(dropSpot(column, 'h', 'unstarted', 'w', 'before')).toEqual({ above: [], below: [...'abcde'], at: -1 })
		expect(dropSpot(column, 'x', 'unstarted', 'gone', 'before')).toBeNull()
	})

	it('finds the same spot, whoever joined, left or moved', () => {
		expect(land('abcdx', 'ba', 'cd')).toBe('abxcd')
		// b was accepted or deleted, then moved to either end
		expect(land('acdx', 'ba', 'cd')).toBe('axcd')
		expect(land('acdxb', 'ba', 'cd')).toBe('axcdb')
		expect(land('bacdx', 'ba', 'cd')).toBe('baxcd')
		expect(land('cabdx', 'ba', 'cd')).toBe('cabxd')
		// n is new
		expect(land('abncdx', 'ba', 'cd')).toBe('abxncd')
	})

	it('goes by the position it saw when its two neighbours have swapped', () => {
		expect(land('acbdx', 'ba', 'cd', { c: 0.5 })).toBe('acbxd')
		expect(land('acbdx', 'ba', 'cd', { b: 2.5 })).toBe('axcbd')
		expect(land('acxbd', 'ba', 'cd', { c: 0.5 })).toBe('acbxd')
	})

	it('goes to the very top or bottom when dropped there', () => {
		expect(land('nabx', '', 'ab')).toBe('xnab')
		expect(land('xabn', 'ba', '')).toBe('abnx')
	})

	it('stays put when it is there already, or nothing it saw is left', () => {
		expect(land('abxcd', 'ba', 'cd')).toBeNull()
		expect(land('abnxcd', 'ba', 'cd', { n: 1.2 })).toBeNull()
		expect(land('mxn', 'ba', 'cd')).toBeNull()
		// From another column it still has to go somewhere
		expect(land('mn', 'ba', 'cd')).toBe('xmn')
		expect(land('', 'ba', 'cd')).toBe('x')
	})

	it('shows the drop with room made for it, and nothing once it has landed', () => {
		const crowded = col(['a', 0], ['b', 1], ['c', 1], ['d', 1 + 1e-9], ['e', 5], ['x', 9])
		const drop = { from: 'current', column: 'current', above: ['b', 'a'], below: ['c', 'd', 'e'], at: 1 } as const
		const changed = applyDrop(crowded, 'x', { ...drop, above: [...drop.above], below: [...drop.below] })
		const after = crowded.map(s => changed.find(c => c.id === s.id) ?? s)
		expect(order(after)).toEqual([...'abxcde'])
		expect(changed.map(s => s.id)).toEqual(['x', 'c', 'd'])
		expect(applyDrop(after, 'x', { ...drop, above: [...drop.above], below: [...drop.below] })).toEqual([])
	})

	it('leaves a story alone that was accepted, or that someone took out of the column it was moved within', () => {
		const spot = { above: [], below: ['a'], at: -1 }
		const within = { ...spot, from: 'icebox', column: 'icebox' } as const
		expect(applyDrop(col(['a', 0, 'unscheduled'], ['x', 1, 'started']), 'x', within)).toEqual([])
		expect(applyDrop(col(['a', 0, 'unscheduled'], ['x', 1, 'accepted']), 'x', within)).toEqual([])
		const across = { ...spot, from: 'icebox', column: 'current' } as const
		expect(applyDrop(col(['a', 0], ['x', 1, 'unscheduled']), 'x', across)).toMatchObject([{ state: 'unstarted', position: -1 }])
	})
})

describe('fittingSlots', () => {
	it('gives the same slots as counting every one from scratch, on many small lists', () => {
		let seed = 7
		const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
		const pick = (from: string[]) => from.filter(() => random(3) === 0)
		for (let run = 0; run < 5000; run++) {
			const ids = Array.from({ length: random(9) }, (_, i) => `s${i}`).sort(() => random(3) - 1)
			// Some the drop saw have left the list since, and nothing keeps one off both sides
			const spot = { above: pick([...ids, 'gone']), below: pick([...ids, 'left']), at: 0 }
			const wrongAt = (slot: number) =>
				ids.filter((id, i) => i >= slot && spot.above.includes(id)).length +
				ids.filter((id, i) => i < slot && spot.below.includes(id)).length
			const counts = [...ids.keys(), ids.length].map(wrongAt)
			const expected = counts.flatMap((count, slot) => (count === Math.min(...counts) ? [slot] : []))
			expect(
				fittingSlots(
					ids.map(id => ({ id })),
					spot,
				),
			).toEqual(expected)
		}
	})
})

describe('dropLanding', () => {
	const column = col(['w1', 5, 'started'], ['w2', 6, 'finished'], ['u1', 1], ['u2', 2])
	const land = (id: string, state: StoryState, over: string | null, placement: DropPlacement, stories = column) => {
		const landing = dropLanding(stories, id, state, over, placement)
		return landing && [landing.above?.id, landing.below?.id, landing.moved]
	}

	it('keeps unstarted stories below work in progress and the other way round', () => {
		expect(land('u2', 'unstarted', 'w1', 'before')).toEqual(['w2', 'u1', true])
		expect(land('u1', 'unstarted', 'w1', 'before')).toEqual(['w2', 'u2', false])
		expect(land('w1', 'started', null, 'after')).toEqual(['w2', 'u1', true])
		expect(land('new', 'unstarted', 'w1', 'before')).toEqual(['w2', 'u1', true])
	})

	it('places a story alone in its group, and one in an empty column', () => {
		const wip = col(['w1', 5, 'started'], ['w2', 6, 'finished'])
		expect(land('new', 'unstarted', 'w1', 'before', wip)).toEqual(['w2', undefined, true])
		expect(land('new', 'unstarted', null, 'after', [])).toEqual([undefined, undefined, true])
		expect(land('new', 'unstarted', 'gone', 'after')).toBeNull()
	})
})

describe('transitionPosition', () => {
	it('puts a started story after finished and delivered ones, above other started and unstarted ones', () => {
		const column = col(['d', 0, 'delivered'], ['f', 1, 'finished'], ['s', 2, 'started'], ['u', 3])
		const position = transitionPosition(column, 'started')
		expect(order([...column, { id: 'new', position }])).toEqual(['d', 'f', 'new', 's', 'u'])
	})

	it('keeps a newly started story below delivered ones even when positions are close together', () => {
		const column = col(['d', 5, 'delivered'], ['s', 5.5, 'started'])
		const position = transitionPosition(column, 'started')
		expect(order([...column, { id: 'new', position }])).toEqual(['d', 'new', 's'])
	})

	it('goes to the top when nothing ranks above it, and to 0 in an empty column', () => {
		expect(transitionPosition(col(['s', 3, 'started'], ['u', 4]), 'delivered')).toBe(2)
		expect(transitionPosition([], 'started')).toBe(0)
	})

	it('goes to the bottom after the last higher-ranked story', () => {
		expect(transitionPosition(col(['d', 0, 'delivered'], ['f', 1, 'finished']), 'unstarted')).toBe(2)
	})

	it('keeps the same positions as before when stored order is display order', () => {
		const column = col(['d', 0, 'delivered'], ['f', 1, 'finished'], ['s', 2, 'started'], ['r', 3, 'rejected'], ['u', 4])
		const states = ['delivered', 'finished', 'started', 'rejected', 'unstarted'] as const
		expect(states.map(state => transitionPosition(column, state))).toEqual([-1, 0.5, 1.5, 2.5, 3.5])
	})

	// Place a story, then read the column back in the board's display order
	const enter = (column: Array<Ordered & { state: StoryState }>, state: StoryState) =>
		[...column, { id: 'new', number: 99, position: transitionPosition(column, state), state }]
			.sort(compareCurrentOrder)
			.map(s => s.id)

	it('lands right after higher-ranked work when an unstarted story is stored level with it', () => {
		const column = col(['d', 10, 'delivered'], ['u', 10], ['s', 10.5, 'started'])
		expect(enter(column, 'started')).toEqual(['d', 'new', 's', 'u'])
	})

	it('goes no further down than it must when older work in progress ties', () => {
		const column = col(['d', 10, 'delivered'], ['s1', 10, 'started'], ['s2', 10.5, 'started'], ['u', 3])
		expect(enter(column, 'started')).toEqual(['d', 's1', 'new', 's2', 'u'])
	})

	it('reads tied work in progress in story number order, whatever order the rows come in', () => {
		const rows = [
			{ id: 'f', number: 2, position: 5, state: 'finished' as const },
			{ id: 'r', number: 1, position: 5, state: 'rejected' as const },
			{ id: 's', number: 3, position: 6, state: 'started' as const },
		]
		expect(enter(rows, 'started')).toEqual(['r', 'f', 'new', 's'])
		expect(enter([...rows].reverse(), 'started')).toEqual(['r', 'f', 'new', 's'])
	})

	it('goes to the top of the unstarted group when that is stored above work in progress', () => {
		const column = col(['u1', 5], ['s', 10, 'started'], ['u2', 20])
		expect(enter(column, 'unstarted')).toEqual(['s', 'new', 'u1', 'u2'])
		expect(enter(column, 'delivered')).toEqual(['new', 's', 'u1', 'u2'])
		expect(enter(column, 'rejected')).toEqual(['s', 'new', 'u1', 'u2'])
	})
})

describe('a drop', () => {
	type Card = { id: string; position: number; state: StoryState }
	// Drop, then read the column back in the board's display order
	const drop = (column: Card[], id: string, state: StoryState, overId: string | null, placement: DropPlacement) => {
		const spot = dropSpot(column, id, state, overId, placement)
		if (!spot) throw new Error('not a drop target')
		const list = column.some(s => s.id === id) ? column : [...column, { id, position: 0, state: 'unscheduled' as const }]
		const changed = applyDrop(list, id, { ...spot, from: column === list ? 'current' : 'icebox', column: 'current' })
		return list
			.map(s => changed.find(c => c.id === s.id) ?? s)
			.sort(compareCurrentOrder)
			.map(s => s.id)
	}
	const column = col(['a', 0], ['b', 1], ['c', 2])

	it('goes before the top card, between two, and after the last, from another column', () => {
		expect(drop(column, 'x', 'unstarted', 'a', 'before')).toEqual(['x', 'a', 'b', 'c'])
		expect(drop(column, 'x', 'unstarted', 'b', 'after')).toEqual(['a', 'b', 'x', 'c'])
		expect(drop(column, 'x', 'unstarted', 'c', 'after')).toEqual(['a', 'b', 'c', 'x'])
	})

	it('takes the place of the card it is over in its own column', () => {
		const up = sameColumnPlacement(column, 'c', 'a')
		const down = sameColumnPlacement(column, 'a', 'c')
		expect([up, down]).toEqual(['before', 'after'])
		expect(drop(column, 'c', 'unstarted', 'a', up)).toEqual(['c', 'a', 'b'])
		expect(drop(column, 'a', 'unstarted', 'c', down)).toEqual(['b', 'c', 'a'])
	})

	it('ends a column one past its last card', () => {
		expect(endPosition(column)).toBe(3)
		expect(endPosition([])).toBe(0)
	})

	const current = col(['invoice', 0, 'started'], ['invite', 1, 'finished'], ['csv', 2, 'rejected'], ['audit', 3], ['usage', 4])

	it('lands an unstarted story dropped among work in progress just below it (audit B1)', () => {
		expect(drop(current, 'search', 'unstarted', 'invite', 'before')).toEqual([
			'invoice',
			'invite',
			'csv',
			'search',
			'audit',
			'usage',
		])
	})

	it('lands work in progress dragged below unstarted stories just above them', () => {
		expect(drop(current, 'invoice', 'started', 'usage', 'after')).toEqual(['invite', 'csv', 'invoice', 'audit', 'usage'])
	})

	it('moves within a group as dropped', () => {
		expect(drop(current, 'usage', 'unstarted', 'audit', 'before')).toEqual(['invoice', 'invite', 'csv', 'usage', 'audit'])
		expect(drop(current, 'csv', 'rejected', 'invoice', 'before')).toEqual(['csv', 'invoice', 'invite', 'audit', 'usage'])
		expect(drop(current, 'search', 'unstarted', null, 'after')).toEqual(['invoice', 'invite', 'csv', 'audit', 'usage', 'search'])
	})

	// Older rows store an unstarted story above work in progress; the board still shows the work in progress first
	const legacy = col(['s', 10, 'started'], ['u1', 5], ['u2', 20])

	it('moves an unstarted story above another when stored positions disagree with the display', () => {
		expect(drop(legacy, 'u2', 'unstarted', 'u1', 'before')).toEqual(['s', 'u2', 'u1'])
	})

	it('drops a started story below another started story when an unstarted one is stored above both', () => {
		const column = [...legacy, { id: 's2', position: 3, state: 'started' as const }]
		expect([...column].sort(compareCurrentOrder).map(s => s.id)).toEqual(['s2', 's', 'u1', 'u2'])
		expect(drop(column, 's2', 'started', 's', 'after')).toEqual(['s', 's2', 'u1', 'u2'])
	})

	it('is null for a target outside the column', () => {
		expect(dropSpot(legacy, 'u2', 'unstarted', 'gone', 'before')).toBeNull()
	})
})

describe('spreadBelow', () => {
	it('moves only the stories crowded together, up to the next real gap', () => {
		expect(spreadBelow(1, [1, 2, 3])).toEqual([{ from: 1, to: 1.5 }])
		expect(spreadBelow(1, [1])).toEqual([{ from: 1, to: 2 }])
		expect(spreadBelow(0, [1e-9, 2e-9, 3, 4])).toEqual([
			{ from: 2e-9, to: 2 },
			{ from: 1e-9, to: 1 },
		])
	})

	it('opens the gap and keeps the order after every single save, however crowded', () => {
		for (let seed = 1; seed <= 2000; seed++) {
			const above = (seed % 7) - 3
			let last = above
			const positions = Array.from({ length: (seed % 12) + 1 }, (_, i) => {
				// Ties, gaps too small to use and ordinary ones, mixed
				const gap = [0, 1e-12, 1e-8, 3e-7, 1e-3, 1][(seed * (i + 3) * 7 + i * i) % 6]
				last = i === 0 ? above + [0, 1e-12, 1e-8][seed % 3] : last + gap
				return last
			})
			let now = positions
			for (const { from, to } of spreadBelow(above, positions)) {
				const next = now.map(p => (p === from ? to : p))
				for (let i = 1; i < next.length; i++) {
					expect(next[i]).toBeGreaterThanOrEqual(next[i - 1])
					// Two that had their own positions never end up sharing one
					if (now[i] !== now[i - 1]) expect(next[i]).not.toBe(next[i - 1])
				}
				now = next
			}
			expect(now[0] - above).toBeGreaterThan(MIN_GAP)
		}
	})
})

describe('compareCurrentOrder', () => {
	it('puts work in progress above unstarted stories stored above it, each group by position', () => {
		const current = col(['old', 0], ['done', 1, 'finished'], ['next', 2], ['back', 3, 'rejected'], ['tie', 2])
		expect([...current].sort(compareCurrentOrder).map(s => s.id)).toEqual(['done', 'back', 'old', 'next', 'tie'])
	})

	it('orders equal positions by story number, as list_stories and next_story do, not by id', () => {
		const tied = [
			{ id: 'zzz', number: 1, position: 2, state: 'unstarted' as const },
			{ id: 'aaa', number: 2, position: 2, state: 'unstarted' as const },
		]
		expect([...tied].sort(compareCurrentOrder).map(s => s.id)).toEqual(['zzz', 'aaa'])
		expect([...tied].sort(comparePosition).map(s => s.id)).toEqual(['zzz', 'aaa'])
	})
})

describe('appendPosition', () => {
	it('keeps parallel appends that read the same column end apart, in number order', () => {
		const column = col(['a', 0], ['b', 3])
		const positions = [12, 10, 11].map(number => appendPosition(column, number))
		expect(new Set(positions).size).toBe(3)
		expect(positions.every(p => p > 3 && p < 5)).toBe(true)
		expect(appendPosition(column, 10)).toBeLessThan(appendPosition(column, 11))
	})
})
