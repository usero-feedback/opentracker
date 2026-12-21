import { describe, expect, it } from 'vitest'
import { parseMentions } from './syntax'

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

	it.each([
		['git revert', 'Revert "[Finishes #12] Round tax"\n\nThis reverts commit 5f2e9c1b7a3d4e6f8091a2b3c4d5e6f708192a3b.'],
		['a merge commit', 'Merge pull request #8 from acme/revert-7-tax\n\nRevert "[Finishes #12] Round tax"'],
		[
			'a merge commit with Windows line ends',
			'Merge pull request #8 from acme/revert-7-tax\r\n\r\nRevert "[Finishes #12] Tax"\r\n',
		],
		['a squash', 'Revert "[Finishes #12] Round tax (#7)" (#8)\n\nReverts acme/web#7'],
		[
			'a squash whose title GitHub broke in two',
			'Revert "Round tax to the nearest cent on every invoice we… (#8)\n\n…send [Finishes #12]"',
		],
		['a quote inside the quote', 'Revert "Say "hi" [Finishes #12]"'],
		['a revert of a revert', 'Revert "Revert "[Finishes #12] Round tax""'],
		['a quote that never ends', 'Revert "[Finishes #12] Round tax'],
	])('only links the story quoted by %s', (_, text) => {
		expect(read(text)).toEqual({ 12: 'mention' })
	})

	it('still finishes what else a message with a revert in it says', () => {
		const squash =
			'Fix rounding (#9)\n\n* Revert "[Finishes #12] Round tax"\n* [Finishes #13] Round it properly\n* [Delivers #14]'
		expect(read(squash)).toEqual({ 12: 'mention', 13: 'finish', 14: 'deliver' })
		expect(read('Revert "[Finishes #12] Tax"\n\n[Finishes #12] by not rounding at all')).toEqual({ 12: 'finish' })
		expect(read('Reverted "tax" in [Finishes #12]')).toEqual({ 12: 'finish' })
	})

	it('stays fast on text made to be slow', () => {
		const start = performance.now()
		for (const piece of ['[', '[#1 ', '<!--', '```', '`', '[Finishes #1', '](', 'Revert "', '\nRevert "', '\nRevert "x" ', '" '])
			parseMentions(piece.repeat(100_000))
		expect(performance.now() - start).toBeLessThan(2_000)
	})

	it.each([
		'Explain `[Finishes #1]` in the docs',
		'Explain ``[Finishes #1]`` in the docs',
		'Explain it\n\n```\n[Finishes #1]\n```',
		'Explain it\n\n~~~md\n[Finishes #1]\n~~~',
		'Explain it\n\n```\n[Finishes #1]',
		'<!-- Write [Finishes #1] to finish a story -->',
		'<!-- never closed [Finishes #1]',
	])('skips the sample in %j, and reads what is around it', text => {
		expect(read(text)).toEqual({})
		expect(read(`[Finishes #12] ${text}`)).toEqual({ 12: 'finish' })
	})

	it('reads on after a sample, whatever is in it', () => {
		expect(read('Strip `<!--` from templates [Finishes #12]')).toEqual({ 12: 'finish' })
		expect(read('<!-- a ` tick --> [Finishes #12] <!-- ` -->')).toEqual({ 12: 'finish' })
		expect(read("Don't trust a lone ` tick\n[Finishes #12] or ` two")).toEqual({ 12: 'finish' })
	})
})
