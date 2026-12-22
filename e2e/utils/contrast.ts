import type { Page } from '@playwright/test'

/** What a colour is for: text needs 4.5:1 (3:1 when large), the rest 3:1. */
export type ContrastKind = 'text' | 'placeholder' | 'icon' | 'field' | 'chart' | 'focus'
export type ContrastState = 'rest' | 'hover' | 'focus' | 'disabled'

export interface ContrastItem {
	kind: ContrastKind
	state: ContrastState
	ratio: number
	need: number
	what: string
	fg: string
	bg: string
}

export const tooFaint = (items: ContrastItem[]): ContrastItem[] => items.filter(i => i.state !== 'disabled' && i.ratio < i.need)

/** One line per distinct problem, worst first. */
export function describeFaint(items: ContrastItem[]): string[] {
	const lines = new Map<string, number>()
	for (const i of [...items].sort((a, b) => a.ratio - b.ratio)) {
		const line = `${i.ratio.toFixed(2)} (needs ${i.need}) ${i.kind}, ${i.state}: ${i.what}, ${i.fg} on ${i.bg}`
		lines.set(line, (lines.get(line) ?? 0) + 1)
	}
	return [...lines].map(([line, count]) => (count > 1 ? `${line} x${count}` : line))
}

/**
 * Measures every visible text, placeholder, icon, field border, chart line and focus mark on the page, at rest and with each control
 * hovered or focused. It rewrites the page's CSS to force those states, so load the page again before using it for anything else.
 */
export async function measureContrast(page: Page): Promise<ContrastItem[]> {
	// Tall enough that nothing is scrolled away, so what lies under each text can be looked up
	const size = page.viewportSize() ?? { width: 1280, height: 720 }
	await page.setViewportSize({ width: size.width, height: 5000 })
	await page.waitForTimeout(150)
	try {
		return await page.evaluate(measureInPage)
	} finally {
		await page.setViewportSize(size)
	}
}

// Runs in the browser, so everything it needs is inside
function measureInPage(): ContrastItem[] {
	type Rgb = [number, number, number]
	type Rgba = [number, number, number, number]
	const HOVER = 'force-hover'
	const FOCUS = 'force-focus'

	// The same rules in the same order, with classes instead of the states a script can't put an element in
	if (!document.getElementById('contrast-states')) {
		const rules: string[] = []
		for (const sheet of [...document.styleSheets]) {
			for (const rule of [...sheet.cssRules]) rules.push(rule.cssText)
			sheet.disabled = true
		}
		const forced = document.createElement('style')
		forced.id = 'contrast-states'
		// The browser's own ring, in the weakest layer so that any rule of ours can still take it away
		forced.textContent =
			`@layer browser { :where(.${FOCUS}) { outline: auto 1px } }\n` +
			rules
				.join('\n')
				.replace(/(?<!\\):hover(?![\w-])/g, `.${HOVER}`)
				.replace(/(?<!\\):focus(-visible|-within)?(?![\w-])/g, `.${FOCUS}`) +
			'\n* { transition: none !important; animation: none !important; pointer-events: auto !important }'
		document.head.append(forced)
	}

	const canvas = document.createElement('canvas')
	canvas.width = canvas.height = 1
	const context = canvas.getContext('2d', { willReadFrequently: true })
	if (!context) throw new Error('no canvas')
	const parsed = new Map<string, Rgba>()
	const parse = (color: string): Rgba => {
		const known = parsed.get(color)
		if (known) return known
		const alpha = /\/\s*([\d.e-]+)(%?)\s*\)$/.exec(color) ?? /^rgba\(.*,\s*([\d.e-]+)()\)$/.exec(color)
		const a = color === 'transparent' ? 0 : alpha ? Number(alpha[1]) / (alpha[2] ? 100 : 1) : 1
		// Painted solid, since a canvas rounds see-through colours badly
		context.fillStyle = alpha ? color.replace(/(\/|,)\s*[\d.e-]+%?\s*\)$/, '$1 1)') : color
		context.fillRect(0, 0, 1, 1)
		const [r, g, b] = context.getImageData(0, 0, 1, 1).data
		const result: Rgba = [r, g, b, a]
		parsed.set(color, result)
		return result
	}
	const over = ([r, g, b, a]: Rgba, under: Rgb, opacity = 1): Rgb => {
		const k = a * opacity
		return [r * k + under[0] * (1 - k), g * k + under[1] * (1 - k), b * k + under[2] * (1 - k)]
	}
	const luminance = (color: Rgb): number => {
		const [r, g, b] = color.map(v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
		return 0.2126 * r + 0.7152 * g + 0.0722 * b
	}
	const contrast = (a: Rgb, b: Rgb): number => {
		const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
		return (hi + 0.05) / (lo + 0.05)
	}
	const hex = (color: Rgb) => '#' + color.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')

	const ancestors = (el: Element): Element[] => {
		const list: Element[] = []
		for (let at: Element | null = el; at; at = at.parentElement) list.push(at)
		return list
	}
	const opacity = (el: Element) => Number(getComputedStyle(el).opacity)

	// The colours of some ink in el and of what lies under it, as painted: every layer below, see-through ones included
	const paint = (el: Element, box: DOMRect, ink: string): { fg: Rgb; bg: Rgb } => {
		const mine = ancestors(el)
		const stack = document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2)
		const at = stack.indexOf(el)
		// Siblings under it count too, such as the field an icon sits on
		const layers = at === -1 ? [...mine] : stack.slice(at)
		for (const a of mine) if (!layers.includes(a)) layers.splice(Math.max(layers.indexOf(a.parentElement ?? a), 0), 0, a)
		let bg: Rgb = [255, 255, 255]
		const groups: { under: Rgb; solid: number }[] = []
		for (const layer of layers.reverse()) {
			const isMine = mine.includes(layer)
			if (isMine && opacity(layer) < 1) groups.push({ under: bg, solid: opacity(layer) })
			const faded = isMine ? 1 : ancestors(layer).reduce((o, a) => (mine.includes(a) ? o : o * opacity(a)), 1)
			bg = over(parse(getComputedStyle(layer).backgroundColor), bg, faded)
		}
		let fg = over(parse(ink), bg)
		for (const { under, solid } of groups.reverse()) {
			fg = over([...fg, 1], under, solid)
			bg = over([...bg, 1], under, solid)
		}
		return { fg, bg }
	}

	const seen = (el: Element) => {
		if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
		// Text for screen readers only is clipped to a pixel
		const { width, height } = el.getBoundingClientRect()
		return (
			ancestors(el).every(a => getComputedStyle(a).clipPath !== 'inset(50%)') &&
			(el instanceof SVGElement || (width > 1 && height > 1))
		)
	}
	const name = (el: Element) => {
		const of = el.closest('button, a, [role=button], input, textarea, select') ?? el
		const text =
			(el.textContent ?? '').trim() ||
			of.getAttribute('aria-label') ||
			of.getAttribute('placeholder') ||
			(of.textContent ?? '').trim()
		const classes = (el.getAttribute('class') ?? '')
			.split(/\s+/)
			.filter(c => /(text|fill|bg|border|ring|opacity|outline|placeholder)-/.test(c))
		return `<${el.tagName.toLowerCase()}> "${text.replace(/\s+/g, ' ').slice(0, 40)}" [${classes.join(' ').slice(0, 140)}]`
	}
	const isDisabled = (el: Element) => el.closest(':disabled, [aria-disabled=true]') !== null

	const items: ContrastItem[] = []
	const add = (el: Element, kind: ContrastKind, state: ContrastState, ink: string, box: DOMRect, need: number) => {
		const { fg, bg } = paint(el, box, ink)
		items.push({
			kind,
			state: isDisabled(el) ? 'disabled' : state,
			ratio: Math.floor(contrast(fg, bg) * 100) / 100,
			need,
			what: name(el),
			fg: hex(fg),
			bg: hex(bg),
		})
	}
	const textNeed = (style: CSSStyleDeclaration) => {
		const px = parseFloat(style.fontSize)
		return px >= 24 || (px >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5
	}

	const measure = (root: Element, state: ContrastState) => {
		for (const el of [root, ...root.querySelectorAll('*')]) {
			const style = getComputedStyle(el)
			const svg = el.closest('svg')
			if (svg && el === svg) {
				const box = el.getBoundingClientRect()
				if (box.width > 0 && box.width <= 40 && seen(el)) {
					// Small drawings such as a chart's legend are coloured inside, not on the svg
					const shape =
						svg.hasAttribute('stroke') || svg.hasAttribute('fill') ? style : getComputedStyle(svg.firstElementChild ?? svg)
					add(
						el,
						'icon',
						state,
						shape.stroke !== 'none' ? shape.stroke : shape.fill === 'none' ? style.color : shape.fill,
						box,
						3,
					)
				}
				continue
			}
			if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
				if (['checkbox', 'radio', 'hidden', 'file', 'range'].includes(el.type) || !seen(el)) continue
				const box = el.getBoundingClientRect()
				if (el.value) add(el, 'text', state, style.color, box, textNeed(style))
				else if (el.placeholder) add(el, 'placeholder', state, getComputedStyle(el, '::placeholder').color, box, textNeed(style))
				continue
			}
			for (const node of el.childNodes) {
				if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim() || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName))
					continue
				const range = document.createRange()
				range.selectNodeContents(node)
				const box = range.getClientRects()[0]
				if (!box || box.width === 0 || !seen(el)) continue
				add(el, 'text', state, svg ? style.fill : style.color, box, textNeed(style))
			}
		}
	}

	measure(document.body, 'rest')

	// A chart's lines and bars; a 1px line is its grid, and a faint fill only shades an area
	for (const shape of document.querySelectorAll('svg :is(path, line, rect, circle)')) {
		const svg = shape.closest('svg')
		if (!svg || svg.getBoundingClientRect().width <= 40 || !seen(svg)) continue
		const style = getComputedStyle(shape)
		const isLine = style.stroke !== 'none'
		if (isLine ? parseFloat(style.strokeWidth) <= 1 : style.fill === 'none' || Number(style.fillOpacity) < 0.5) continue
		// A dot is outlined in the colour behind it
		add(
			shape,
			'chart',
			'rest',
			isLine && !(shape instanceof SVGCircleElement) ? style.stroke : style.fill,
			shape.getBoundingClientRect(),
			3,
		)
	}

	for (const field of document.querySelectorAll('input, textarea, select, [role=combobox]')) {
		const style = getComputedStyle(field)
		if (field instanceof HTMLInputElement) {
			if (['radio', 'hidden', 'file', 'range'].includes(field.type)) continue
			// The browser draws the others itself
			if (field.type === 'checkbox' && style.appearance !== 'none') continue
		}
		if (!seen(field) || parseFloat(style.borderTopWidth) === 0 || parse(style.borderTopColor)[3] === 0 || !field.parentElement)
			continue
		add(field.parentElement, 'field', 'rest', style.borderTopColor, field.getBoundingClientRect(), 3)
		const item = items[items.length - 1]
		item.what = name(field)
		if (isDisabled(field)) item.state = 'disabled'
	}

	// Only what hover changes is worth another look
	const atRest = new Set(items.map(i => `${i.what}${i.fg}${i.bg}`))
	const controls = [
		...document.querySelectorAll(
			'a, button, input, textarea, select, label, li, tr, summary, [role=button], [role=option], [role=menuitem], .group',
		),
	].filter(seen)
	for (const el of controls) {
		const marked = ancestors(el)
		for (const m of marked) m.classList.add(HOVER)
		const from = items.length
		measure(el, 'hover')
		const changed = items.splice(from).filter(i => !atRest.has(`${i.what.replace(` ${HOVER}`, '')}${i.fg}${i.bg}`))
		items.push(...changed)
		for (const m of marked) m.classList.remove(HOVER)
	}

	for (const el of document.querySelectorAll('a[href], button, input, textarea, select, summary, [tabindex="0"]')) {
		if (!seen(el) || isDisabled(el) || !el.parentElement || (el instanceof HTMLInputElement && el.type === 'hidden')) continue
		// A field's ring can sit on a box around it
		const boxes = ancestors(el).slice(1, 4)
		// Every mark it could have, by where it is, so that only what focus changes counts
		const look = () => {
			const marks = new Map<string, string>()
			const style = getComputedStyle(el)
			if (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) {
				marks.set(`outline ${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`, style.outlineColor)
			}
			const styles = [
				style,
				getComputedStyle(el, '::after'),
				getComputedStyle(el, '::before'),
				...boxes.map(b => getComputedStyle(b)),
			]
			for (const [i, { boxShadow }] of styles.entries()) {
				for (const shadow of boxShadow.split(/,(?![^(]*\))/)) {
					const color = /^\s*((?:rgb|rgba|oklch|oklab|color|lab)\([^)]*\))/.exec(shadow)?.[1]
					const spread = Number(/([\d.]+)px(?:\s+inset)?\s*$/.exec(shadow)?.[1] ?? 0)
					if (color && spread > 0) marks.set(`ring ${i} ${shadow.trim()}`, color)
				}
			}
			marks.set(`border ${style.borderTopColor}`, style.borderTopColor)
			marks.set(`background ${style.backgroundColor}`, style.backgroundColor)
			if (style.textDecorationLine === 'underline') marks.set('underline', style.color)
			return marks
		}
		const atRestLook = look()
		const marked = ancestors(el)
		for (const m of marked) m.classList.add(FOCUS)
		const marks = [...look()].filter(([where]) => !atRestLook.has(where)).map(([, color]) => color)
		const box = el.getBoundingClientRect()
		const from = items.length
		for (const mark of marks) add(el.parentElement, 'focus', 'focus', mark, box, 3)
		for (const m of marked) m.classList.remove(FOCUS)
		// Already focused, so nothing changed: its border is the mark
		if (marks.length === 0 && el === document.activeElement)
			add(el.parentElement, 'focus', 'focus', getComputedStyle(el).borderTopColor, box, 3)
		const best = items.splice(from).sort((a, b) => b.ratio - a.ratio)[0]
		if (best) items.push({ ...best, what: name(el) })
		else items.push({ kind: 'focus', state: 'focus', ratio: 1, need: 3, what: `no focus mark: ${name(el)}`, fg: '', bg: '' })
	}
	return items
}
