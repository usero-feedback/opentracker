import { describe, expect, it } from 'vitest'
import { startedByFor, storiesFor } from './agent-presence'

describe('who started a story, as each visitor sees it', () => {
	it('shows the team the key name and the public only "agent"', () => {
		for (const role of ['owner', 'member', 'viewer'] as const) expect(startedByFor(role, 'claude-laptop')).toBe('claude-laptop')
		expect(startedByFor('public', 'claude-laptop')).toBe('agent')
	})

	it('leaves a person’s start (no key) as only the time for everyone', () => {
		expect(startedByFor('owner', null)).toBeNull()
		expect(startedByFor('public', null)).toBeNull()
	})

	it('masks key and requester names on every story the public is sent and leaves the team’s untouched', () => {
		const stories = [
			{ id: 'a', startedBy: 'Laptop (will@example.com)', requestedBy: 'will' },
			{ id: 'b', startedBy: null, requestedBy: null },
		]
		expect(storiesFor('public', stories)).toEqual([
			{ id: 'a', startedBy: 'agent', requestedBy: null },
			{ id: 'b', startedBy: null, requestedBy: null },
		])
		expect(storiesFor('owner', stories)).toBe(stories)
		expect(storiesFor('viewer', stories)).toBe(stories)
	})
})
