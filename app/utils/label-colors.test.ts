import { describe, expect, it } from 'vitest'
import { contrastRatio, mix, parseHex, type Rgb, TEXT_CONTRAST, toOklab } from './contrast'
import { LABEL_COLORS, labelChip, labelText } from './label-colors'

const rgb = (color: string): Rgb => {
	const parsed = parseHex(color)
	if (!parsed) throw new Error(`${color} is no colour`)
	return parsed
}
const SLATE_700: Rgb = [49, 65, 88]
const SLATE_800: Rgb = [29, 41, 61]
const TINTS = [0.133, 0.2]

const hue = ([, a, b]: readonly [number, number, number]) => (Math.atan2(b, a) * 180) / Math.PI
const chroma = ([, a, b]: readonly [number, number, number]) => Math.hypot(a, b)

// Every mix of 0, 51, ... 255, which is what an import can bring, coarsely
const steps = [0, 51, 102, 153, 204, 255]
const EVERY = steps.flatMap(r =>
	steps.flatMap(g => steps.map(b => '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join(''))),
)

describe('label colours', () => {
	it.each([...LABEL_COLORS])('%s from the default set reads on its chip and barely changes', color => {
		for (const tint of TINTS) {
			const chip = labelChip(color, tint)
			expect(contrastRatio(rgb(chip.color), rgb(chip.backgroundColor))).toBeGreaterThanOrEqual(TEXT_CONTRAST)
			expect(toOklab(rgb(chip.color))[0] - toOklab(rgb(color))[0]).toBeLessThan(0.05)
		}
	})

	it('any colour reads on its chip, and as text on the lightest surface', () => {
		const faint = EVERY.filter(color => {
			const chips = TINTS.map(tint => labelChip(color, tint))
			return (
				chips.some(c => contrastRatio(rgb(c.color), rgb(c.backgroundColor)) < TEXT_CONTRAST) ||
				[SLATE_700, SLATE_800].some(surface => contrastRatio(rgb(labelText(color)), surface) < TEXT_CONTRAST)
			)
		})
		expect(faint).toEqual([])
	})

	it('any colour keeps its hue, and greys stay grey', () => {
		const strayed = EVERY.filter(color => {
			const before = toOklab(rgb(color))
			const after = toOklab(rgb(labelChip(color).color))
			if (chroma(before) < 0.02) return chroma(after) > 0.02
			const turn = Math.abs(((hue(after) - hue(before) + 540) % 360) - 180)
			return turn > 4 || chroma(after) < Math.min(chroma(before) * 0.9, 0.05)
		})
		expect(strayed).toEqual([])
	})

	it('any colour still reads on a quiet card, never brighter than on the others', () => {
		const wrong = EVERY.filter(color => {
			const quiet = labelChip(color, 0.2, true)
			return (
				contrastRatio(rgb(quiet.color), rgb(quiet.backgroundColor)) < TEXT_CONTRAST ||
				toOklab(rgb(quiet.color))[0] > toOklab(rgb(labelChip(color, 0.2).color))[0] + 0.01
			)
		})
		expect(wrong).toEqual([])
	})

	it('leaves a colour that already reads alone', () => {
		expect(labelChip('#fbbf24').color).toBe('#fbbf24')
		expect(labelText('#FFFF00')).toBe('#ffff00')
	})

	it('reads short and see-through colours, and gives an unreadable one a grey', () => {
		expect(labelChip('#f00')).toEqual(labelChip('#ff0000'))
		expect(labelChip('#f008')).toEqual(labelChip('#ff0000'))
		expect(labelChip('#ff000080')).toEqual(labelChip('#ff0000'))
		const grey = labelChip('#12345')
		expect(contrastRatio(rgb(grey.color), rgb(grey.backgroundColor))).toBeGreaterThanOrEqual(TEXT_CONTRAST)
	})
})

describe('contrastRatio', () => {
	it('matches WCAG', () => {
		expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21)
		expect(contrastRatio([119, 119, 119], [255, 255, 255])).toBeCloseTo(4.48, 2)
	})

	it('mixes as the browser paints', () => {
		expect(mix([255, 255, 255], [0, 0, 0], 0.2)).toEqual([51, 51, 51])
	})
})
