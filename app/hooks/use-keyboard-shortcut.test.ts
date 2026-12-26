import { describe, expect, it } from 'vitest'
import { keyOf, matchesShortcut, type KeyPress } from './use-keyboard-shortcut'

const press = (key: string, mods: Partial<KeyPress> = {}): KeyPress => ({
	key,
	code: '',
	metaKey: false,
	ctrlKey: false,
	altKey: false,
	shiftKey: false,
	repeat: false,
	defaultPrevented: false,
	isComposing: false,
	keyCode: 0,
	target: null,
	...mods,
})

describe('matchesShortcut', () => {
	it('fires on the plain key, Caps Lock or not', () => {
		expect(matchesShortcut(press('a'), 'a')).toBe(true)
		expect(matchesShortcut(press('A'), 'a')).toBe(true)
	})

	it('takes ? and / as typed, Shift included', () => {
		expect(matchesShortcut(press('?'), '?')).toBe(true)
		expect(matchesShortcut(press('/'), '/')).toBe(true)
		expect(matchesShortcut(press('/', { metaKey: true }), '/')).toBe(false)
	})

	it('ignores Cmd+A, Ctrl+A, Alt+A and held keys', () => {
		expect(matchesShortcut(press('a', { metaKey: true }), 'a')).toBe(false)
		expect(matchesShortcut(press('a', { ctrlKey: true }), 'a')).toBe(false)
		expect(matchesShortcut(press('a', { altKey: true }), 'a')).toBe(false)
		expect(matchesShortcut(press('a', { repeat: true }), 'a')).toBe(false)
	})
	it('takes Shift with a letter for another key', () => {
		expect(matchesShortcut(press('A', { shiftKey: true }), 'a')).toBe(false)
		expect(matchesShortcut(press('?', { shiftKey: true }), '?')).toBe(true)
	})

	it('leaves the keys that compose a character alone', () => {
		expect(matchesShortcut(press('a', { isComposing: true }), 'a')).toBe(false)
		expect(matchesShortcut(press('a', { keyCode: 229 }), 'a')).toBe(false)
	})

	it('knows a letter by its key on a keyboard of another alphabet', () => {
		expect(matchesShortcut(press('о', { code: 'KeyJ' }), 'j')).toBe(true)
		// Where the letter is on the keys, it is what is typed that counts
		expect(keyOf({ key: 'j', code: 'KeyC' })).toBe('j')
		expect(keyOf({ key: 'é', code: 'Digit2' })).toBe('é')
	})
})
