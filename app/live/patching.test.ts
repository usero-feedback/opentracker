import { afterEach, describe, expect, it, vi } from 'vitest'
import { isPatching, PATCH_FLAG, takesDriftReports } from './patching'

afterEach(() => {
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
})

// When the constant is turned on, this test goes: it is here so that doing so is a decision
describe('patching boards', () => {
	it('is off, but a test can turn it on in development', () => {
		expect(isPatching()).toBe(false)
		vi.stubGlobal(PATCH_FLAG, true)
		expect(isPatching()).toBe(true)
	})

	it('can’t be turned on by a visitor to the live site', () => {
		vi.stubEnv('DEV', false)
		vi.stubEnv('VITE_PATCH_BOARDS', '1')
		vi.stubGlobal(PATCH_FLAG, true)
		expect(isPatching()).toBe(false)
		expect(takesDriftReports()).toBe(false)
	})
})
