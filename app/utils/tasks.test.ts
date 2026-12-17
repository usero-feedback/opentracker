import { describe, expect, it } from 'vitest'
import { parseTasks, setTaskDone, taskProgress } from './tasks'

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
