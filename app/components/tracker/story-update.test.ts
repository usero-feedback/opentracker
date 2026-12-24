import { describe, expect, it } from 'vitest'
import { fieldUpdate, parsePoints, savedValue, type EditableField } from './story-update'
import type { DescribedStory } from './types'

const story: DescribedStory = {
	id: 's1',
	number: 1,
	pivotalId: null,
	title: 'Old title',
	description: 'Old description',
	tasks: null,
	type: 'feature',
	state: 'unstarted',
	points: 2,
	labels: [],
	commentCount: 0,
	priority: false,
	iteration: 1,
	position: 0,
	deadline: null,
	acceptedAt: null,
	finishedAt: null,
	waitedDays: null,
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
	createdAt: new Date(),
	updatedAt: new Date(),
}

const update = (field: EditableField, text: string, base: string, sent: string[] = []) => fieldUpdate(field, { text, base, sent })

describe('fieldUpdate', () => {
	it('sends only the field that changed, and nothing for an unchanged one', () => {
		expect(update('description', 'New', 'Old description')).toEqual({
			description: 'New',
			baseDescription: 'Old description',
			sent: [],
		})
		expect(update('points', '2', savedValue('points', story))).toBeNull()
		expect(update('title', '  Old title ', 'Old title')).toBeNull()
	})

	it('tells the server which texts a title edit may replace', () => {
		expect(update('title', ' New ', 'Old title', ['Ne'])).toEqual({ title: 'New', baseTitle: 'Old title', sent: ['Ne'] })
	})

	it('sends an undo of a version that was already sent', () => {
		expect(update('title', 'Old title', 'Old title', ['New'])).toEqual({
			title: 'Old title',
			baseTitle: 'Old title',
			sent: ['New'],
		})
		expect(update('points', '2', '2', ['3'])).toEqual({ points: '2' })
	})

	it('clears points, a deadline or a proof link with an empty string', () => {
		expect(update('points', 'unestimated', '2')).toEqual({ points: '' })
		expect(update('deadline', '', '2027-01-31')).toEqual({ deadline: '' })
		expect(update('proofUrl', ' https://github.com/o/r/pull/1 ', '')).toEqual({ proofUrl: 'https://github.com/o/r/pull/1' })
		expect(update('proofUrl', '', 'https://preview.example.com')).toEqual({ proofUrl: '' })
	})

	it('keeps the saved title when the field is emptied', () => {
		expect(update('title', '   ', 'Old title')).toBeNull()
	})

	it('diffs against the value when editing began, so a change saved meanwhile survives an untouched field', () => {
		// Editing began on "unstarted"; an agent finished it meanwhile, so the live value is "finished"
		const live = { ...story, state: 'finished' as const }
		const begun = savedValue('state', story)
		// The field was not changed: nothing is sent, the agent's state stands
		expect(update('state', begun, begun)).toBeNull()
		// Diffing against the live value instead would send the stale state back
		expect(update('state', begun, savedValue('state', live))).toEqual({ state: 'unstarted' })
		// A real edit is sent
		expect(update('state', 'started', begun)).toEqual({ state: 'started' })
	})
})

describe('parsePoints', () => {
	it('returns null for unestimated or junk instead of NaN', () => {
		expect(parsePoints('4')).toBe(4)
		expect(parsePoints('unestimated')).toBeNull()
		expect(parsePoints('')).toBeNull()
		expect(parsePoints(undefined)).toBeNull()
	})
})
