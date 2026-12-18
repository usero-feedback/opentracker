import { describe, expect, it } from 'vitest'
import { parseStoryParam, storyLink } from './story-link'

describe('parseStoryParam', () => {
	it('reads story numbers, with or without the TR- prefix', () => {
		expect(parseStoryParam('12')).toEqual({ number: 12 })
		expect(parseStoryParam('tr-12')).toEqual({ number: 12 })
	})

	it('treats anything else as a story id, including uuids that start with a digit', () => {
		expect(parseStoryParam('4f3a9c2e-1b2c-4d5e-8f90-123456789abc')).toEqual({ id: '4f3a9c2e-1b2c-4d5e-8f90-123456789abc' })
		expect(parseStoryParam('cmiwznt5o0001')).toEqual({ id: 'cmiwznt5o0001' })
	})

	it('ignores a missing or blank param', () => {
		expect(parseStoryParam(null)).toBeNull()
		expect(parseStoryParam(' ')).toBeNull()
	})
})

describe('storyLink', () => {
	it('names the story and nothing else, whatever view it was copied from', () => {
		expect(storyLink('https://x.test/tracker/p1?story=abc&view=icebox', 7)).toBe('https://x.test/tracker/p1?story=7')
	})
})
