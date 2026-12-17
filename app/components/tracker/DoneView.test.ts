import { describe, expect, it } from 'vitest'
import { storyAnnouncements } from './dnd-announcements'
import { groupDoneByIteration } from './DoneView'
import type { Story } from './types'

const start = new Date('2025-03-03T00:00:00Z')

function accepted(id: string, acceptedAt: string, points: number | null): Story {
	return {
		id,
		number: 1,
		title: id,
		description: '',
		type: 'feature',
		state: 'accepted',
		points,
		priority: false,
		iteration: null,
		position: 0,
		deadline: null,
		blockedReason: null,
		startedAt: null,
		startedBy: null,
		proofUrl: null,
		labels: [],
		comments: [],
		commentCount: 0,
		acceptedAt: new Date(acceptedAt),
		createdAt: start,
		updatedAt: start,
	}
}

describe('groupDoneByIteration', () => {
	it('groups by iteration, newest first, with the points of each', () => {
		const groups = groupDoneByIteration(
			[
				accepted('a', '2025-03-04T10:00:00Z', 2),
				accepted('b', '2025-03-12T10:00:00Z', 4),
				accepted('c', '2025-03-05T10:00:00Z', 1),
				accepted('d', '2025-03-13T10:00:00Z', null),
			],
			start,
			7,
		)
		expect(groups.map(g => [g.iteration, g.points, g.stories.map(s => s.id)])).toEqual([
			[2, 4, ['d', 'b']],
			[1, 3, ['c', 'a']],
		])
		expect(groups[1].start.toISOString()).toBe('2025-03-03T00:00:00.000Z')
		expect(groups[1].end.toISOString()).toBe('2025-03-09T00:00:00.000Z')
	})

	it('keeps history from before the project start in its own iteration', () => {
		const groups = groupDoneByIteration([accepted('old', '2025-02-20T10:00:00Z', 8)], start, 7)
		expect(groups[0].iteration).toBe(-1)
		expect(groups[0].start.toISOString()).toBe('2025-02-17T00:00:00.000Z')
	})
})

describe('storyAnnouncements', () => {
	const announce = storyAnnouncements(id => ({ s1: 'Fix login', s2: 'Dark mode' })[id])

	it('names stories and columns instead of ids', () => {
		const active = { id: 's1' }
		expect(announce.onDragStart({ active } as never)).toBe('Picked up Fix login.')
		expect(announce.onDragEnd({ active, over: { id: 'icebox-column' } } as never)).toBe('Dropped Fix login into Icebox.')
		expect(announce.onDragEnd({ active, over: { id: 's2' } } as never)).toBe('Dropped Fix login next to Dark mode.')
	})
})
