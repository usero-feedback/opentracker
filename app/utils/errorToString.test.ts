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
