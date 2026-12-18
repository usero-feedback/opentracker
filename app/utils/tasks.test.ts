import { describe, expect, it } from 'vitest'
import { keepTheirTicks, parseTasks, setTaskDone, taskProgress } from './tasks'

const description = [
	'Ship the importer.',
	'',
	'- [x] Parse the CSV',
	'- [ ] Map states',
	'  * [X] Nested, capital X',
	'- not a task',
	'```',
	'- [ ] inside a code block',
	'```',
	'+ [ ] Plus bullet\r',
].join('\n')

describe('parseTasks', () => {
	it('finds checkbox lines with their line index, skipping code blocks and plain bullets', () => {
		expect(parseTasks(description)).toEqual([
			{ line: 2, done: true, text: 'Parse the CSV' },
			{ line: 3, done: false, text: 'Map states' },
			{ line: 4, done: true, text: 'Nested, capital X' },
			{ line: 9, done: false, text: 'Plus bullet' },
		])
	})

	it('needs the space after the box', () => {
		expect(parseTasks('- [ ]\n-[ ] no\n- [] no')).toEqual([])
	})
})

describe('taskProgress', () => {
	it('counts done of total, or null with no tasks', () => {
		expect(taskProgress(description)).toEqual({ done: 2, total: 4 })
		expect(taskProgress('Just prose')).toBeNull()
	})
})

describe('setTaskDone', () => {
	it('ticks and unticks one line and leaves the rest byte for byte', () => {
		const ticked = setTaskDone(description, 3, true)
		expect(ticked.split('\n')[3]).toBe('- [x] Map states')
		expect(ticked.replace('- [x] Map states', '- [ ] Map states')).toBe(description)
		expect(setTaskDone(ticked, 3, false)).toBe(description)
		expect(setTaskDone(description, 9, true).split('\n')[9]).toBe('+ [x] Plus bullet\r')
	})

	it('ignores lines that are not tasks, including ones inside code blocks', () => {
		expect(setTaskDone(description, 0, true)).toBe(description)
		expect(setTaskDone(description, 7, true)).toBe(description)
		expect(setTaskDone(description, 99, true)).toBe(description)
	})
})

describe('keepTheirTicks', () => {
	const base = '- [ ] alpha\n- [ ] beta\n- [ ] gamma\n\nBody'

	it('keeps ticks made on another board under an edit that started before them', () => {
		const theirs = '- [x] alpha\n- [x] beta\n- [ ] gamma\n\nBody'
		const mine = '- [ ] alpha\n- [ ] beta\n- [ ] gamma\n\nBody\nMore from B'
		expect(keepTheirTicks(base, theirs, mine)).toBe('- [x] alpha\n- [x] beta\n- [ ] gamma\n\nBody\nMore from B')
	})

	it('follows a task the edit moved to another line', () => {
		const theirs = '- [ ] alpha\n- [x] beta\n- [ ] gamma\n\nBody'
		const mine = 'Intro\n- [ ] gamma\n- [ ] alpha\n- [ ] beta\n\nBody'
		expect(keepTheirTicks(base, theirs, mine)).toBe('Intro\n- [ ] gamma\n- [ ] alpha\n- [x] beta\n\nBody')
	})

	it('leaves a task the edit ticked or unticked itself as the edit has it', () => {
		const theirs = '- [x] alpha\n- [ ] beta\n- [ ] gamma\n\nBody'
		const mine = '- [ ] alpha\n- [x] beta\n- [ ] gamma\n\nBody'
		expect(keepTheirTicks(base, theirs, mine)).toBe('- [x] alpha\n- [x] beta\n- [ ] gamma\n\nBody')
		const untickedBack = '- [x] alpha\n- [ ] beta'
		expect(keepTheirTicks(untickedBack, '- [x] alpha\n- [x] beta', '- [ ] alpha\n- [ ] beta')).toBe('- [ ] alpha\n- [x] beta')
	})

	it('drops a tick whose task the edit deleted or reworded', () => {
		const theirs = '- [x] alpha\n- [ ] beta\n- [ ] gamma\n\nBody'
		expect(keepTheirTicks(base, theirs, '- [ ] beta\n- [ ] gamma\n\nBody')).toBe('- [ ] beta\n- [ ] gamma\n\nBody')
		expect(keepTheirTicks(base, theirs, '- [ ] alpha two\n- [ ] beta')).toBe('- [ ] alpha two\n- [ ] beta')
	})

	it('returns the edit as written when nothing changed underneath or the text changed beyond ticks', () => {
		const mine = '- [ ] alpha\nnew'
		expect(keepTheirTicks(base, base, mine)).toBe(mine)
		expect(keepTheirTicks(base, '- [x] alpha\n- [ ] beta\nrewritten by an agent', mine)).toBe(mine)
	})
})
