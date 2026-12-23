import { describe, expect, it } from 'vitest'
import { startedByFor, startedByNames, startedByText, storiesFor } from './agent-presence'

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
		const nobody = {
			startedBy: null,
			startedByPerson: null,
			startedByEmail: null,
			requestedBy: null,
			requestedByEmail: null,
			requestedById: null,
		}
		// The initials of the name they chose would tell a visitor more than those of the email
		const pip = { userId: 'u1', email: 'pip.reed@example.com', name: 'Zoe Quinn', initials: 'ZQ' }
		const stories = [
			{
				id: 'a',
				startedBy: 'Laptop (pip@example.com)',
				startedByPerson: 'Zoe Quinn',
				startedByEmail: 'pip.reed@example.com',
				requestedBy: 'Zoe Quinn',
				requestedByEmail: 'pip.reed@example.com',
				requestedById: 'u1',
				owners: [pip],
			},
			{ id: 'b', ...nobody, owners: [] },
		]
		expect(storiesFor('public', stories)).toEqual([
			{
				id: 'a',
				...nobody,
				startedBy: 'agent',
				owners: [{ userId: null, email: null, name: null, initials: 'PR' }],
			},
			{ id: 'b', ...nobody, owners: [] },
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

	it('puts the email behind a chosen name in the tooltip, and nothing new for anyone else', () => {
		expect(startedByText('Sam Lee', 'sam@example.com', 'claude code')).toBe('Sam Lee (sam@example.com) with claude code')
		expect(startedByText('sam', 'sam@example.com', 'claude code')).toBe('sam with claude code')
		expect(startedByText('Sam', 'sl@example.com', 'sam')).toBe('Sam (sl@example.com)')
		expect(startedByText(null, null, 'claude code')).toBe('claude code')
	})

	it('shows the agent alone to the public, and when the data is older than the page', () => {
		expect(startedByNames(null, 'agent')).toEqual({ lead: 'agent', agent: null })
		expect(startedByNames(undefined, 'claude code')).toEqual({ lead: 'claude code', agent: null })
	})
})
