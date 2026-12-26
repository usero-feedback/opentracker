import { afterEach, describe, expect, it, vi } from 'vitest'
import { covers, isPatching, PATCH_FLAG, servesPatches } from './patching'

const OURS = 'cmxrh85e90001sp0d2fguli3g'

afterEach(() => {
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
})

it.each<[string, Parameters<typeof covers>[0], boolean, boolean]>([
	['nobody', 'nobody', false, false],
	['a list', [OURS], true, false],
	['an empty list', [], false, false],
	['everyone', 'everyone', true, true],
])('patching for %s', (_, patched, ours, another) => {
	expect([covers(patched, OURS), covers(patched, 'another')]).toEqual([ours, another])
})

// When the constant is turned on, these change: they are here so that doing so is a decision
describe('patching boards', () => {
	it('is off, but a test can turn it on in development', () => {
		expect(isPatching(OURS)).toBe(false)
		vi.stubGlobal(PATCH_FLAG, true)
		expect(isPatching(OURS)).toBe(true)
	})

	it('can’t be turned on by a visitor to the live site', () => {
		vi.stubEnv('DEV', false)
		vi.stubEnv('VITE_PATCH_BOARDS', '1')
		vi.stubGlobal(PATCH_FLAG, true)
		expect(isPatching(OURS)).toBe(false)
		expect(servesPatches(OURS)).toBe(false)
	})
})
