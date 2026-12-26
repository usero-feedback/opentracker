import { describe, expect, it } from 'vitest'
import type { KeyPress } from '~/hooks/use-keyboard-shortcut'
import { buttonKeyOf, hasMoved, neighbour, stepFrom, stepOf, type Stop } from './board-steps'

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

describe('stepOf', () => {
	const onStory = { onStory: true, singleKeys: true }

	it('moves with j and k anywhere, and with the arrows from a story', () => {
		expect(stepOf(press('j'), { onStory: false, singleKeys: true })).toBe('down')
		expect(stepOf(press('k'), { onStory: false, singleKeys: true })).toBe('up')
		expect(stepOf(press('ArrowDown'), onStory)).toBe('down')
		expect(stepOf(press('ArrowLeft'), onStory)).toBe('left')
		expect(stepOf(press('ArrowDown'), { onStory: false, singleKeys: true })).toBeNull()
	})

	it('keeps going while a key is held', () => {
		expect(stepOf(press('j', { repeat: true }), onStory)).toBe('down')
	})

	it('keeps the arrows when single keys are off', () => {
		expect(stepOf(press('j'), { onStory: true, singleKeys: false })).toBeNull()
		expect(stepOf(press('ArrowDown'), { onStory: true, singleKeys: false })).toBe('down')
	})

	it('leaves keys held with others, used keys and composing alone', () => {
		for (const mods of [
			{ metaKey: true },
			{ ctrlKey: true },
			{ altKey: true },
			{ shiftKey: true },
			{ defaultPrevented: true },
			{ isComposing: true },
		]) {
			expect(stepOf(press('j', mods), onStory)).toBeNull()
			expect(stepOf(press('ArrowDown', mods), onStory)).toBeNull()
		}
	})
})

describe('buttonKeyOf', () => {
	it('is one letter or digit, and Shift+A to accept', () => {
		for (const key of ['s', 'f', 'd', 'r', 'p', '0', '8']) expect(buttonKeyOf(press(key))).toBe(key)
		expect(buttonKeyOf(press('A', { shiftKey: true }))).toBe('Shift+a')
		// a adds a story, also with Caps Lock on
		expect(buttonKeyOf(press('a'))).toBeNull()
		expect(buttonKeyOf(press('A'))).toBeNull()
		expect(buttonKeyOf(press('S'))).toBe('s')
		expect(buttonKeyOf(press('S', { shiftKey: true }))).toBeNull()
		// Digits take Shift on a French keyboard
		expect(buttonKeyOf(press('2', { shiftKey: true }))).toBe('2')
		for (const key of ['x', 'Enter', ' ', 'z', '?']) expect(buttonKeyOf(press(key))).toBeNull()
	})

	it('counts a held key once, and never with another key held or while composing', () => {
		for (const mods of [
			{ repeat: true },
			{ metaKey: true },
			{ ctrlKey: true },
			{ altKey: true },
			{ defaultPrevented: true },
			{ isComposing: true },
			{ keyCode: 229 },
		]) {
			expect(buttonKeyOf(press('s', mods))).toBeNull()
			expect(buttonKeyOf(press('A', { shiftKey: true, ...mods }))).toBeNull()
		}
	})
})

describe('stepFrom', () => {
	const at = (id: string | null, top: number): Stop => ({ id, top })
	const lanes = [[at('a', 0), at('b', 50), at(null, 100), at('late', 150)], [], [at('x', 10), at('y', 60), at('z', 400)]]
	const to = (from: string, step: 'up' | 'down' | 'left' | 'right') => stepFrom(lanes, from, step)

	it('goes down and up a list, and stops at its ends', () => {
		expect(to('a', 'down')?.id).toBe('b')
		expect(to('b', 'up')?.id).toBe('a')
		expect(to('a', 'up')).toBeNull()
		expect(to('z', 'down')).toBeNull()
	})

	it('stops at "Show more" on the way down, not on the way up', () => {
		expect(to('b', 'down')).toEqual(at(null, 100))
		expect(to('late', 'up')?.id).toBe('b')
	})

	it('goes across to the story at the same height, past an empty list', () => {
		expect(to('b', 'right')?.id).toBe('y')
		expect(to('z', 'left')?.id).toBe('late')
		expect(to('a', 'left')).toBeNull()
		expect(to('x', 'right')).toBeNull()
	})

	it('goes nowhere from a story that is not there', () => {
		expect(to('gone', 'down')).toBeNull()
	})
})

describe('neighbour', () => {
	const there =
		(...ids: string[]) =>
		(id: string) =>
			ids.includes(id)

	it('is the next one still there, or the one before at the end', () => {
		expect(neighbour(['a', 'b', 'c', 'd'], 'b', there('a', 'd'))).toBe('d')
		expect(neighbour(['a', 'b', 'c'], 'c', there('a', 'b'))).toBe('b')
		expect(neighbour(['a', 'b', 'c'], 'b', there('a', 'c'), 'up')).toBe('a')
		expect(neighbour(['a'], 'a', there())).toBeNull()
		expect(neighbour(['a'], 'x', there('a'))).toBeNull()
	})
})

describe('hasMoved', () => {
	it('is about the stories above it, and being there at all', () => {
		expect(hasMoved(['a', 'b', 'c'], ['a', 'b', 'c'], 'b')).toBe(false)
		expect(hasMoved(['a', 'b', 'c'], ['b', 'a', 'c'], 'b')).toBe(true)
		expect(hasMoved(['a', 'b', 'c'], ['a', 'c', 'b'], 'b')).toBe(true)
		expect(hasMoved(['a', 'b', 'c'], ['a', 'c'], 'b')).toBe(true)
		// What happens below it leaves it where it was
		expect(hasMoved(['a', 'b', 'c'], ['a', 'b'], 'b')).toBe(false)
	})
})
