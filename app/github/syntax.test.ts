import { describe, expect, it } from 'vitest'
import { parseMentions, pullRequestText } from './syntax'

const read = (text: string) => Object.fromEntries(parseMentions(text))

describe('commit syntax', () => {
	it.each(['finish', 'finishes', 'finished', 'fix', 'fixes', 'fixed', 'complete', 'completes', 'completed'])(
		'finishes on %s, in any case, before or after the number',
		verb => {
			for (const word of [verb, verb.toUpperCase(), verb[0].toUpperCase() + verb.slice(1)]) {
				expect(read(`[${word} #12] Round tax`)).toEqual({ 12: 'finish' })
				expect(read(`Round tax [#12 ${word}]`)).toEqual({ 12: 'finish' })
			}
		},
	)

	it.each(['deliver', 'delivers', 'delivered', 'DELIVERS'])('delivers on %s', verb => {
		expect(read(`[${verb} #12]`)).toEqual({ 12: 'deliver' })
	})

	it('reads several numbers in one bracket, and several brackets', () => {
		expect(read('[Finishes #12 #13]')).toEqual({ 12: 'finish', 13: 'finish' })
		expect(read('[fixes: #12, #13 and #14]')).toEqual({ 12: 'finish', 13: 'finish', 14: 'finish' })
		expect(read('[Finishes #12] [Delivers #13]\n\n[#14]')).toEqual({ 12: 'finish', 13: 'deliver', 14: 'start' })
	})

	it('keeps the furthest thing asked of a story, in either order', () => {
		expect(read('[#12] [Finishes #12]')).toEqual({ 12: 'finish' })
		expect(read('[Delivers #12] [Finishes #12]')).toEqual({ 12: 'deliver' })
	})

	it.each([
		'Fixes #12',
		'fix #12, closes #13',
		'Finishes [12]',
		'(Finishes #12)',
		'[Finishes] #12',
		'[Finishes 12]',
		'[WIP #12]',
		'[not finished #12]',
		'[Closes #12]',
		'[unfinished #12]',
		'[acme/web#12]',
		'[Finishes #12, delivers #13]',
		'[#12](https://github.com/acme/web/issues/12)',
		'[Finishes #0]',
		'[Finishes #99999999999]',
		'[Finishes\n#12]',
	])('leaves %j alone', text => {
		expect(read(text)).toEqual({})
	})

	it('only links the story a revert quotes', () => {
		expect(read('Revert "[Finishes #12] Round tax"\n\nThis reverts commit 5f2e.')).toEqual({ 12: 'mention' })
	})

	it('stays fast on text made to be slow', () => {
		const start = performance.now()
		for (const piece of ['[', '[#1 ', '<!--', '```', '`', '[Finishes #1', ']('])
			parseMentions(pullRequestText('x', piece.repeat(100_000)))
		expect(performance.now() - start).toBeLessThan(2_000)
	})
})

describe('pull request text', () => {
	it('reads the title and body, not template hints or code', () => {
		const body = [
			'<!-- Write [Finishes #1] to finish a story -->',
			'[Finishes #12]',
			'Now `[Finishes #2]` works:',
			'```\n[Finishes #3]\n```',
			'<!-- never closed [Finishes #4]',
		].join('\n')
		expect(read(pullRequestText('[#11] Tax', body))).toEqual({ 11: 'start', 12: 'finish' })
		expect(read(pullRequestText('[Delivers #11]', null))).toEqual({ 11: 'deliver' })
	})
})
