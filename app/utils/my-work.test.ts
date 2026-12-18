import { describe, expect, it } from 'vitest'
import { groupMyWork, myWorkCount, windowMyWork } from './my-work'
import type { StoryState } from './tracker-db.server'

const ME = 'me'
const story = (id: string, state: StoryState, position: number, owners: Array<string | null> = [ME]) => ({
	id,
	state,
	position,
	owners: owners.map(userId => ({ userId })),
})

describe('groupMyWork', () => {
	it('groups what I own by state, rework first, in board order', () => {
		const groups = groupMyWork(
			[
				story('next', 'unstarted', 5),
				story('doing-2', 'started', 2),
				story('review', 'delivered', 1),
				story('doing-1', 'started', 1),
				story('rework', 'rejected', 9),
				story('done', 'finished', 3),
			],
			ME,
		)
		expect(groups.map(g => [g.state, g.stories.map(s => s.id)])).toEqual([
			['rejected', ['rework']],
			['started', ['doing-1', 'doing-2']],
			['finished', ['done']],
			['delivered', ['review']],
			['unstarted', ['next']],
		])
		expect(myWorkCount(groups)).toBe(6)
	})

	it('leaves out other people’s work, the icebox, accepted stories and empty groups', () => {
		const groups = groupMyWork(
			[
				story('pair', 'started', 1, ['someone', ME]),
				story('theirs', 'started', 2, ['someone']),
				story('nobody', 'started', 3, []),
				story('iced', 'unscheduled', 1),
				story('shipped', 'accepted', 1),
				// The public's owners carry no ids, so nothing is ever theirs
				story('masked', 'started', 4, [null]),
			],
			ME,
		)
		expect(groups).toEqual([{ state: 'started', stories: [expect.objectContaining({ id: 'pair' })] }])
	})

	it('breaks a tie in position by story number, as the board does', () => {
		const tied = [
			{ ...story('a', 'started', 1), number: 9 },
			{ ...story('b', 'started', 1), number: 2 },
		]
		expect(groupMyWork(tied, ME)[0].stories.map(s => s.id)).toEqual(['b', 'a'])
	})
})

describe('windowMyWork', () => {
	const groups = groupMyWork(
		[story('r1', 'rejected', 1), story('s1', 'started', 1), story('s2', 'started', 2), story('u1', 'unstarted', 1)],
		ME,
	)
	const shown = (limit: number) => {
		const { groups: windowed, hidden } = windowMyWork(groups, limit)
		return { ids: windowed.map(g => g.shown.map(s => s.id)), counts: windowed.map(g => g.stories.length), hidden }
	}

	it('cuts the list at the limit, keeping each shown group whole in its count', () => {
		expect(shown(2)).toEqual({ ids: [['r1'], ['s1']], counts: [1, 2], hidden: 2 })
		expect(shown(3)).toEqual({ ids: [['r1'], ['s1', 's2']], counts: [1, 2], hidden: 1 })
		expect(shown(200)).toEqual({ ids: [['r1'], ['s1', 's2'], ['u1']], counts: [1, 2, 1], hidden: 0 })
	})
})
