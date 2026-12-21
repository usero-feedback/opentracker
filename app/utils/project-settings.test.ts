import { describe, expect, it } from 'vitest'
import { editedSettings, followSaved, overtakenMessage, overtakenSettings, type ProjectSettings } from './project-settings'

const saved: ProjectSettings = {
	name: 'Acme',
	iterationLength: 7,
	startWeekday: 1,
	pointScale: 'powers',
	initialVelocity: 10,
	velocityWindow: 3,
	estimateBugsAndChores: false,
}

describe('followSaved', () => {
	it('keeps edited settings and what they began from, and moves the rest on', () => {
		const edit = { settings: { ...saved, name: 'Typing' }, base: saved }
		const now = { ...saved, name: 'Theirs', iterationLength: 14 }
		expect(followSaved(edit, now)).toEqual({
			settings: { ...now, name: 'Typing' },
			base: { ...now, name: 'Acme' },
		})
	})

	it('keeps a half-cleared velocity', () => {
		const edit = { settings: { ...saved, initialVelocity: NaN }, base: saved }
		expect(followSaved(edit, saved).settings.initialVelocity).toBeNaN()
	})
})

describe('editedSettings', () => {
	it('is nothing on a page just opened, even for a name saved with a stray space', () => {
		const spaced = { ...saved, name: 'Acme ' }
		expect(editedSettings({ settings: spaced, base: spaced })).toEqual({})
		expect(editedSettings({ settings: { ...spaced, name: ' Acme Ltd ' }, base: spaced })).toEqual({ name: 'Acme Ltd' })
		expect(editedSettings({ settings: { ...saved, name: 'Acme ' }, base: saved })).toEqual({})
	})
})

describe('overtakenSettings', () => {
	it('finds only edited settings someone else set to something else', () => {
		const now = { ...saved, name: 'Theirs', iterationLength: 14, velocityWindow: 2 }
		expect(overtakenSettings({ name: 'Mine', iterationLength: 14, initialVelocity: 5 }, saved, now)).toEqual({ name: 'Theirs' })
		expect(overtakenSettings({ name: 'Mine' }, { name: 'Theirs' }, now)).toEqual({})
	})

	it('says what they changed', () => {
		expect(overtakenMessage({ pointScale: 'linear', name: 'Theirs' })).toBe(
			'Someone else changed the name and the point scale. Save again to use yours.',
		)
	})
})
