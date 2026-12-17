import { describe, expect, it } from 'vitest'
import { startedByFor, storiesFor } from './agent-presence'

describe('who started a story, as each visitor sees it', () => {
	it('shows the owner the key name and a public viewer only "agent"', () => {
		expect(startedByFor('owner', 'claude-laptop')).toBe('claude-laptop')
		expect(startedByFor('viewer', 'claude-laptop')).toBe('agent')
	})

	it('leaves a person’s start (no key) as only the time for everyone', () => {
		expect(startedByFor('owner', null)).toBeNull()
		expect(startedByFor('viewer', null)).toBeNull()
	})

	it('masks every story a viewer is sent and leaves the owner’s untouched', () => {
		const stories = [
			{ id: 'a', startedBy: 'Laptop (will@example.com)' },
			{ id: 'b', startedBy: null },
		]
		expect(storiesFor('viewer', stories)).toEqual([
			{ id: 'a', startedBy: 'agent' },
			{ id: 'b', startedBy: null },
		])
		expect(storiesFor('owner', stories)).toBe(stories)
	})
})
