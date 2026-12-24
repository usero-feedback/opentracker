import { expect, it } from 'vitest'
import { describeError } from './errorToString'

it('says the message once when the stack already has it', () => {
	const text = describeError(new TypeError('No such story'))
	expect(text).toMatch(/^TypeError: No such story\n\s+at /)
	expect(text.match(/No such story/g)).toHaveLength(1)
})

it('names a cause, and stops when errors cause each other', () => {
	const inner = new Error('D1 is down')
	const outer = new Error('Save failed', { cause: inner })
	expect(describeError(outer)).toMatch(/Save failed[\s\S]*Caused by: Error: D1 is down/)
	inner.cause = outer
	expect(describeError(outer).match(/Caused by/g)).toHaveLength(3)
})

it('takes what is thrown that is not an error', () => {
	expect(describeError('plain')).toBe('plain')
	expect(describeError(undefined)).toBe('undefined')
})

it('never throws, whatever was thrown or is the cause', () => {
	const loop: { self?: unknown } = {}
	loop.self = loop
	expect(describeError(loop)).toBe('[object Object]')
	expect(describeError(new Error('Save failed', { cause: loop }))).toContain('Caused by: [object Object]')
	expect(describeError(new Error('Save failed', { cause: { id: 1n } }))).toContain('Caused by: [object Object]')
	expect(describeError(Object.assign(new Error('Odd'), { stack: 42 }))).toBe('Error: Odd')
	expect(describeError(Object.assign(new Error(), { message: 42 }))).toContain('42')
})
