import { describe, expect, it } from 'vitest'
import { matchesShortcut } from './use-keyboard-shortcut'

const press = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; repeat: boolean }> = {}) => ({
	key,
	metaKey: false,
	ctrlKey: false,
	altKey: false,
	repeat: false,
	defaultPrevented: false,
	target: null,
	...mods,
})

describe('matchesShortcut', () => {
	it('fires on the plain key, either case', () => {
		expect(matchesShortcut(press('a'), 'a')).toBe(true)
		expect(matchesShortcut(press('A'), 'a')).toBe(true)
	})

	it('takes ? and / as typed, Shift included', () => {
		expect(matchesShortcut(press('?'), '?')).toBe(true)
		expect(matchesShortcut(press('/'), '/')).toBe(true)
		expect(matchesShortcut(press('/', { metaKey: true }), '/')).toBe(false)
	})

	it('takes Cmd+Z and Ctrl+Z when asked to, and never the plain key, Shift, Alt or a held one', () => {
		const undo = (mods: Parameters<typeof press>[1], shiftKey = false) =>
			matchesShortcut({ ...press('z', mods), shiftKey }, 'z', { mod: true })
		expect([undo({ metaKey: true }), undo({ ctrlKey: true })]).toEqual([true, true])
		expect(undo({})).toBe(false)
		expect(undo({ metaKey: true }, true)).toBe(false)
		expect(undo({ metaKey: true, altKey: true })).toBe(false)
		expect(undo({ metaKey: true, repeat: true })).toBe(false)
	})

	it('ignores Cmd+A, Ctrl+A, Alt+A and held keys', () => {
		expect(matchesShortcut(press('a', { metaKey: true }), 'a')).toBe(false)
		expect(matchesShortcut(press('a', { ctrlKey: true }), 'a')).toBe(false)
		expect(matchesShortcut(press('a', { altKey: true }), 'a')).toBe(false)
		expect(matchesShortcut(press('a', { repeat: true }), 'a')).toBe(false)
	})
})
