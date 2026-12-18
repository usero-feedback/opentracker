import { describe, expect, it } from 'vitest'
import { nextKeyName } from './ApiKeysSection'

describe('nextKeyName', () => {
	it('is Claude Code when that is free', () => {
		expect(nextKeyName([])).toBe('Claude Code')
		expect(nextKeyName(['laptop', 'Claude Code 2'])).toBe('Claude Code')
	})

	it('counts up past every taken name, whatever its case', () => {
		expect(nextKeyName(['claude code'])).toBe('Claude Code 2')
		expect(nextKeyName(['Claude Code', 'CLAUDE CODE 2', 'Claude Code 4'])).toBe('Claude Code 3')
	})
})
