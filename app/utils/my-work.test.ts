import { describe, expect, it } from 'vitest'
import { groupMyWork, myWorkCount } from './my-work'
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
})
