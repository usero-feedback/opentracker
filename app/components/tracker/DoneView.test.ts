import { describe, expect, it } from 'vitest'
import { storyAnnouncements, type AnnouncedStory } from './dnd-announcements'
import { groupDoneByIteration, iterationRangeLabel, windowDone } from './DoneView'
import type { Story } from './types'
import { fixedCalendar } from '~/utils/iterations'

const start = new Date('2025-03-03T00:00:00Z')

function accepted(id: string, acceptedAt: string, points: number | null): Story {
	return {
		id,
		number: 1,
		pivotalId: null,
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
		startedByPerson: null,
		startedByEmail: null,
		proofUrl: null,
		requestedBy: null,
		requestedByEmail: null,
		requestedById: null,
		owners: [],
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
			fixedCalendar(start, 7),
		)
		expect(groups.map(g => [g.iteration, g.points, g.stories.map(s => s.id)])).toEqual([
			[2, 4, ['d', 'b']],
			[1, 3, ['c', 'a']],
		])
		expect(groups[1].start.toISOString()).toBe('2025-03-03T00:00:00.000Z')
		expect(groups[1].end.toISOString()).toBe('2025-03-09T00:00:00.000Z')
	})

	it('keeps history from before the project start in its own iteration', () => {
		const groups = groupDoneByIteration([accepted('old', '2025-02-20T10:00:00Z', 8)], fixedCalendar(start, 7))
		expect(groups[0].iteration).toBe(-1)
		expect(groups[0].start.toISOString()).toBe('2025-02-17T00:00:00.000Z')
	})
})

describe('windowDone', () => {
	const weekly = fixedCalendar(start, 7)
	const stories = [
		accepted('new-a', '2025-03-18T10:00:00Z', 1),
		accepted('new-b', '2025-03-17T10:00:00Z', 2),
		accepted('mid', '2025-03-11T10:00:00Z', 4),
		accepted('old-a', '2025-03-04T10:00:00Z', 1),
		accepted('old-b', '2025-03-05T10:00:00Z', 1),
	]

	it('shows the newest iterations whole, stopping once the limit is reached', () => {
		expect(windowDone(stories, weekly, 1).map(s => s.id)).toEqual(['new-a', 'new-b'])
		expect(windowDone(stories, weekly, 3).map(s => s.id)).toEqual(['new-a', 'new-b', 'mid'])
		expect(windowDone(stories, weekly, 4).map(s => s.id)).toEqual(['new-a', 'new-b', 'mid', 'old-b', 'old-a'])
	})

	it('returns the list untouched when it fits', () => {
		expect(windowDone(stories, weekly, 200)).toBe(stories)
	})
})

describe('iterationRangeLabel', () => {
	const now = new Date('2026-12-17T12:00:00Z')
	const d = (iso: string) => new Date(`${iso}T00:00:00Z`)

	it('leaves the year off this year and shows it for any other (audit B4)', () => {
		expect(iterationRangeLabel(d('2026-12-14'), d('2026-12-20'), now)).toBe('14 Dec to 20 Dec')
		expect(iterationRangeLabel(d('2025-03-17'), d('2025-03-23'), now)).toBe('17 Mar to 23 Mar 2025')
	})

	it('shows both years when an iteration crosses New Year', () => {
		expect(iterationRangeLabel(d('2025-12-29'), d('2026-01-04'), now)).toBe('29 Dec 2025 to 4 Jan 2026')
	})
})

describe('storyAnnouncements', () => {
	const stories: Record<string, AnnouncedStory> = {
		s1: { title: 'Fix login', column: 'current-column' },
		s2: { title: 'Dark mode', column: 'icebox-column' },
	}
	const announce = storyAnnouncements(id => stories[id])
	const active = { id: 's1' }
	const at = (id: string) => ({ active, over: { id } }) as never

	it('says where the story is, by title and column', () => {
		expect(announce.onDragStart({ active } as never)).toBe('Picked up Fix login.')
		// dnd-kit starts it over itself, which must not replace that
		expect(announce.onDragOver(at('s1'))).toBeUndefined()
		expect(announce.onDragOver(at('s2'))).toBe('Next to Dark mode in Icebox.')
		expect(announce.onDragOver(at('icebox-column'))).toBe('At the end of Icebox.')
		expect(announce.onDragOver(at('s1'))).toBe('Back where it was.')
	})

	it('names where it really lands, not what it is over', () => {
		const lands = storyAnnouncements(
			id => stories[id],
			(active, over) => (over.id === 's2' ? 'icebox-column' : active.id),
		)
		expect(lands.onDragOver(at('s2'))).toBe('At the end of Icebox.')
		expect(lands.onDragOver(at('icebox-column'))).toBe('Back where it was.')
		expect(lands.onDragEnd(at('icebox-column'))).toBe('Dropped Fix login where it was.')
	})

	it('leaves the column out for an epic, which has none', () => {
		const epics = storyAnnouncements(id => ({ title: id }))
		expect(epics.onDragOver(at('Search'))).toBe('Next to Search.')
	})

	it('says where it was dropped', () => {
		expect(announce.onDragEnd(at('s2'))).toBe('Dropped Fix login next to Dark mode in Icebox.')
		expect(announce.onDragEnd(at('current-column'))).toBe('Dropped Fix login at the end of Current / Backlog.')
		expect(announce.onDragEnd(at('s1'))).toBe('Dropped Fix login where it was.')
	})
})
