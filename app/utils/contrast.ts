export type Rgb = readonly [number, number, number]
type Lab = readonly [number, number, number]

/** WCAG's minimum for body text. */
export const TEXT_CONTRAST = 4.5

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const fromLinear = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)

/** Reads #rgb, #rgba, #rrggbb and #rrggbbaa, dropping any alpha; null for anything else. */
export function parseHex(color: string): Rgb | null {
	const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color)?.[1]
	if (hex === undefined) return null
	const step = hex.length < 6 ? 1 : 2
	const channel = (i: number) => parseInt(hex.slice(i * step, (i + 1) * step).repeat(step === 1 ? 2 : 1), 16)
	return [channel(0), channel(1), channel(2)]
}

export const toHex = (color: Rgb): string => '#' + color.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')

/** The top colour laid over the bottom one at this strength, 0 to 1, as the browser paints it. */
export const mix = (top: Rgb, bottom: Rgb, strength: number): Rgb => {
	const at = (i: 0 | 1 | 2) => Math.round(top[i] * strength + bottom[i] * (1 - strength))
	return [at(0), at(1), at(2)]
}

function luminance([r, g, b]: Rgb): number {
	return 0.2126 * toLinear(r / 255) + 0.7152 * toLinear(g / 255) + 0.0722 * toLinear(b / 255)
}

/** WCAG contrast, 1 to 21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
	const [x, y] = [luminance(a), luminance(b)]
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

// OKLab, where lightness changes without shifting the hue: https://bottosson.github.io/posts/oklab/
export function toOklab(color: Rgb): Lab {
	const [r, g, b] = [toLinear(color[0] / 255), toLinear(color[1] / 255), toLinear(color[2] / 255)]
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	]
}

// Null outside what a screen can show
function fromOklab([L, a, b]: Lab): Rgb | null {
	const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
	const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
	const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
	const linear = [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	]
	if (linear.some(v => v < -0.0005 || v > 1.0005)) return null
	const at = (i: 0 | 1 | 2) => Math.round(255 * Math.min(1, Math.max(0, fromLinear(Math.max(0, linear[i])))))
	return [at(0), at(1), at(2)]
}

// This lightness with as much of the colour's own strength as a screen can show there
function atLightness([, a, b]: Lab, lightness: number): Rgb {
	for (let strength = 1; strength > 0; strength -= 0.02) {
		const color = fromOklab([lightness, a * strength, b * strength])
		if (color) return color
	}
	return fromOklab([lightness, 0, 0]) ?? [255, 255, 255]
}

/** The colour itself where it already reads on this background, or else the nearest lighter one of the same hue that does. */
export function readableOn(color: Rgb, background: Rgb, min = TEXT_CONTRAST): Rgb {
	if (contrastRatio(color, background) >= min) return color
	const lab = toOklab(color)
	for (let lightness = lab[0]; lightness < 1; lightness += 0.005) {
		const lighter = atLightness(lab, lightness)
		if (contrastRatio(lighter, background) >= min) return lighter
	}
	return [255, 255, 255]
}
