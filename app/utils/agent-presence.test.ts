import { describe, expect, it } from 'vitest'
import { startedByFor, startedByNames, storiesFor } from './agent-presence'

describe('who started a story, as each visitor sees it', () => {
	it('shows the team the key name and the public only "agent"', () => {
		for (const role of ['owner', 'member', 'viewer'] as const) expect(startedByFor(role, 'claude-laptop')).toBe('claude-laptop')
		expect(startedByFor('public', 'claude-laptop')).toBe('agent')
	})

	it('leaves a person’s start (no key) as only the time for everyone', () => {
		expect(startedByFor('owner', null)).toBeNull()
		expect(startedByFor('public', null)).toBeNull()
	})

	it('masks key, requester and owner names on every story the public is sent and leaves the team’s untouched', () => {
		const will = { userId: 'u1', email: 'will.smith@example.com', name: 'will.smith', initials: 'WS' }
		const stories = [
			{
				id: 'a',
				startedBy: 'Laptop (will@example.com)',
				startedByPerson: 'will.smith',
				requestedBy: 'will',
				requestedById: 'u1',
				owners: [will],
			},
			{ id: 'b', startedBy: null, startedByPerson: null, requestedBy: null, requestedById: null, owners: [] },
		]
		expect(storiesFor('public', stories)).toEqual([
			{
				id: 'a',
				startedBy: 'agent',
				startedByPerson: null,
				requestedBy: null,
				requestedById: null,
				owners: [{ userId: null, email: null, name: null, initials: 'WS' }],
			},
			{ id: 'b', startedBy: null, startedByPerson: null, requestedBy: null, requestedById: null, owners: [] },
		])
		expect(storiesFor('owner', stories)).toBe(stories)
		expect(storiesFor('viewer', stories)).toBe(stories)
	})
})

describe('the names on a started card', () => {
	it('puts the person first and the key as its owner typed it after', () => {
		expect(startedByNames('will', 'claude code')).toEqual({ lead: 'will', agent: 'claude code' })
	})

	it('says a key named like its owner once', () => {
		expect(startedByNames('will', 'Will')).toEqual({ lead: 'will', agent: null })
	})

	it('shows the agent alone to the public, and when the data is older than the page', () => {
		expect(startedByNames(null, 'agent')).toEqual({ lead: 'agent', agent: null })
		expect(startedByNames(undefined, 'claude code')).toEqual({ lead: 'claude code', agent: null })
	})
})
