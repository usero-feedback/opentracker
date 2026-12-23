import { describe, expect, it } from 'vitest'
import { keyActor, userActor, type StoryChange } from '~/utils/story-events.server'
import { buildPayloads } from './payload.server'
import type { QueuedEvent, StorySnapshot } from './queue.server'

const at = new Date('2026-12-18T09:00:00.000Z')
const project = { id: 'p1', name: 'Acme', estimateBugsAndChores: false }
const ana = userActor({ id: 'u1', email: 'ana@example.com' })
const story: StorySnapshot = {
	id: 's1',
	number: 12,
	title: 'Charge tax',
	type: 'feature',
	state: 'started',
	points: 2,
	labels: ['billing'],
	owners: ['ana@example.com'],
}
const changed = (...changes: StoryChange[]): QueuedEvent => ({
	projectId: 'p1',
	actor: ana,
	at,
	kind: 'story',
	storyId: 's1',
	changes,
})
const build = (events: QueuedEvent[], stories = [story], name: string | null = null) =>
	buildPayloads(
		events,
		project,
		new Map(stories.map(s => [s.id, s])),
		new Map([['u1', { email: 'ana@example.com', name }]]),
		'https://t.example',
	)

describe('webhook payloads', () => {
	it('sends a state change with the story, the person and the change', () => {
		expect(build([changed({ field: 'state', oldValue: 'unstarted', newValue: 'started' })])).toEqual([
			{
				event: 'story.state_changed',
				at: '2026-12-18T09:00:00.000Z',
				project: { id: 'p1', name: 'Acme' },
				actor: { type: 'person', name: 'ana', person: 'ana' },
				story: {
					number: 12,
					id: 's1',
					title: 'Charge tax',
					type: 'feature',
					state: 'started',
					points: 2,
					labels: ['billing'],
					owners: ['ana@example.com'],
					url: 'https://t.example/tracker/p1?story=12',
				},
				changes: [{ field: 'state', from: 'unstarted', to: 'started' }],
			},
		])
	})

	it('sends one event for everything a request changed on a story, first value to last', () => {
		const payloads = build([
			changed({ field: 'title', oldValue: 'A', newValue: 'B' }, { field: 'points', oldValue: null, newValue: '2' }),
			changed({ field: 'title', oldValue: 'B', newValue: 'C' }, { field: 'priority', oldValue: 'false', newValue: 'true' }),
			changed({ field: 'label', oldValue: null, newValue: 'x' }, { field: 'label', oldValue: null, newValue: 'y' }),
		])
		expect(payloads).toHaveLength(1)
		expect(payloads[0]).toMatchObject({
			event: 'story.updated',
			changes: [
				{ field: 'title', from: 'A', to: 'C' },
				{ field: 'points', from: null, to: 2 },
				{ field: 'priority', from: false, to: true },
				{ field: 'label', from: null, to: 'x' },
				{ field: 'label', from: null, to: 'y' },
			],
		})
	})

	it('sends nothing for a change undone in the same request', () => {
		expect(
			build([
				changed({ field: 'title', oldValue: 'A', newValue: 'B' }),
				changed({ field: 'title', oldValue: 'B', newValue: 'A' }),
			]),
		).toEqual([])
	})

	it('folds the rest of a creating request into story.created', () => {
		const payloads = build([
			changed({ field: 'created', oldValue: null, newValue: 'Charge tax' }),
			changed({ field: 'state', oldValue: 'unscheduled', newValue: 'started' }),
		])
		expect(payloads.map(p => p.event)).toEqual(['story.created'])
		expect(payloads[0]).not.toHaveProperty('changes')
	})

	it('names agents by their key and shows no email but the story owners', () => {
		const agent = keyActor({ id: 'u1' }, { id: 'k1', name: 'bot@example.com' })
		const [payload] = build([
			{ ...changed({ field: 'requester', oldValue: 'bo@example.com', newValue: 'cy@example.com' }), actor: agent },
		])
		expect(payload?.actor).toEqual({ type: 'agent', name: 'bot', person: 'ana' })
		expect(payload?.changes).toEqual([{ field: 'requester', from: 'bo', to: 'cy' }])
	})

	it('adds the name someone chose beside the one receivers already read', () => {
		const change = changed({ field: 'state', oldValue: 'unstarted', newValue: 'started' })
		const agent = keyActor({ id: 'u1' }, { id: 'k1', name: 'claude code' })
		const [byPerson] = build([change], [story], 'Ana Lopez')
		const [byAgent] = build([{ ...change, actor: agent }], [story], 'Ana Lopez')
		expect(byPerson?.actor).toEqual({ type: 'person', name: 'ana', person: 'Ana Lopez' })
		expect(byAgent?.actor).toEqual({ type: 'agent', name: 'claude code', person: 'Ana Lopez' })
	})

	it('covers deletes, comments, epics and imports', () => {
		const base = { projectId: 'p1', actor: ana, at }
		const payloads = build([
			{ ...base, kind: 'deleted', story: { ...story, id: 'gone', number: 3, type: 'bug' } },
			{ ...base, kind: 'comment', storyId: 's1', comment: { id: 'c1', content: 'Looks good' } },
			{
				...base,
				kind: 'epic',
				epic: { id: 'e1', name: 'billing', description: null },
				changes: [{ field: 'position', from: 2, to: 1 }],
			},
			{ ...base, kind: 'import', stories: 40 },
		])
		expect(payloads.map(p => p.event)).toEqual(['story.deleted', 'comment.added', 'epic.changed', 'import'])
		// Points the project doesn't count are left out, as on the board
		expect(payloads[0]?.story).toMatchObject({ id: 'gone', number: 3, points: null })
		expect(payloads[1]?.comment).toEqual({ id: 'c1', content: 'Looks good' })
		expect(payloads[2]?.epic?.url).toBe('https://t.example/tracker/p1?epic=e1')
		expect(payloads[3]?.import).toEqual({ stories: 40 })
	})

	it('leaves a story that is already gone to its delete event', () => {
		expect(build([changed({ field: 'title', oldValue: 'A', newValue: 'B' })], [])).toEqual([])
	})
})
