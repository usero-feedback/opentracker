import { useEffect, useLayoutEffect, useRef } from 'react'
import { singleKeysOn } from '~/hooks/use-single-keys'
import { isCommand } from '~/utils/platform'
import { cameByKey, focusCard, focusRinged, isRinged, ring } from './keyboard-drag'
import { buttonKeyOf, hasMoved, neighbour, stepFrom, stepOf, type Step, type Stop } from './board-steps'

// Long enough to see where the ring went, and that a second press would not be for the story it was meant for
const SEEN_MS = 400
const BY_HAND = ['wheel', 'touchmove', 'pointerdown']
// The sticky heading over a list
const HEADING = 36

const isShown = (el: Element) => el.getClientRects().length > 0

/** The lists on screen, left to right. */
const shownLanes = () => [...document.querySelectorAll<HTMLElement>('[data-lane]')].filter(isShown)

const stopsIn = (lane: Element) => [...lane.querySelectorAll<HTMLElement>('[data-stop]')]

const idOf = (stop: HTMLElement): string | null => stop.dataset.stop || null

const idsIn = (lane: Element | null | undefined): string[] => (lane ? stopsIn(lane).flatMap(s => idOf(s) ?? []) : [])

export const cardOf = (storyId: string): HTMLElement | null => {
	const card = document.querySelector<HTMLElement>(`[data-lane] [data-stop="${CSS.escape(storyId)}"]`)
	return card && isShown(card) ? card : null
}

/** On screen, below its list's sticky heading. */
function isInView(card: HTMLElement): boolean {
	const { top, bottom } = card.getBoundingClientRect()
	const list = card.closest('[data-lane]')?.getBoundingClientRect()
	return list !== undefined && bottom > list.top + HEADING && top < Math.min(list.bottom, window.innerHeight)
}

/**
 * Brings the focused story back when what is above it grows, as an open story does while it loads. Safari would leave it pushed
 * out of view. Once someone scrolls by hand, the page is theirs.
 */
function keepInView(card: HTMLElement): () => void {
	const lane = card.closest('[data-lane]')
	if (!lane) return () => {}
	const sizes = new ResizeObserver(() => card.isConnected && card.scrollIntoView({ block: 'nearest' }))
	for (const child of lane.children) sizes.observe(child)
	const stop = () => {
		sizes.disconnect()
		for (const type of BY_HAND) window.removeEventListener(type, stop, true)
		window.removeEventListener('keydown', onKey, true)
	}
	const onKey = (e: KeyboardEvent) => {
		if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) stop()
	}
	for (const type of BY_HAND) window.addEventListener(type, stop, { capture: true, passive: true })
	window.addEventListener('keydown', onKey, true)
	return stop
}

/** Presses the button on a story that has this key, if it is there to press. */
export function pressOn(card: HTMLElement, key: string): HTMLButtonElement | null {
	const button = card.querySelector<HTMLButtonElement>(`button[data-key="${CSS.escape(key)}"]:not(:disabled)`)
	if (!button || !isShown(button)) return null
	button.click()
	return button
}

let letGo = () => {}
// Moved by the board, not by the person
let isOurs = false

function focusOurs(card: HTMLElement, focus = focusRinged): void {
	isOurs = true
	focus(card)
	isOurs = false
}

export function goTo(card: HTMLElement): void {
	letGo()
	focusOurs(card, focusCard)
	card.scrollIntoView({ block: 'nearest' })
	letGo = keepInView(card)
}

/** The first one in view, where the keyboard starts from nothing. */
function firstInView(): HTMLElement | null {
	for (const lane of shownLanes()) {
		const top = Math.max(0, lane.getBoundingClientRect().top) + HEADING
		const stops = stopsIn(lane).filter(idOf)
		const first = stops.find(s => s.getBoundingClientRect().bottom > top) ?? stops.at(-1)
		if (first) return first
	}
	return null
}

interface Focused {
	id: string
	title: string
	el: HTMLElement
	/** Every story in its list, in order */
	order: string[]
	/** Reached by key, or put there by the board, and not clicked since */
	isRinged: boolean
}

interface BoardFocus {
	/** A story is being moved, and the keys are that move's */
	isDragging: boolean
	/** Stories whose place or state changed here, not yet saved */
	changing: readonly string[]
	/** For a screen reader */
	say: (note: string) => void
	copyNumber: (storyNumber: string) => void
}

/**
 * Moves the keyboard from story to story, presses their buttons, and keeps it on the same one as the board changes around it.
 * A story someone else takes away leaves nothing focused, so the next key can't land on its neighbour.
 */
export function useBoardFocus({ isDragging, changing, say, copyNumber }: BoardFocus): {
	press: (storyId: string, key: string) => void
} {
	const focused = useRef<Focused | null>(null)
	const lost = useRef<Focused | null>(null)
	/** Waits for the stories a "Show more" brings */
	const waiting = useRef<string | null>(null)
	const changed = useRef<ReadonlySet<string>>(new Set())
	/** The ring moved on after this key. Until it has been seen there, another press is still meant for the last story */
	const movedOn = useRef<{ key: string; seenAt: number } | null>(null)
	const lastKey = useRef('')
	/** What was pressed, to say once it has gone through */
	const pressed = useRef<{ id: string; label: string } | null>(null)
	const latest = useRef({ isDragging, say, copyNumber })
	latest.current = { isDragging, say, copyNumber }

	const pressButton = (card: HTMLElement, id: string, title: string, key: string): boolean => {
		lastKey.current = key
		const button = pressOn(card, key)
		const label = button?.getAttribute('aria-label')
		if (label) pressed.current = { id, label: `${label}: ${title}` }
		// Nothing on the board shows this one before it is saved
		if (label && button?.closest('[aria-label="Estimate"]')) latest.current.say(`${label}: ${title}`)
		return button !== null
	}
	const latestPress = useRef(pressButton)
	latestPress.current = pressButton

	useEffect(() => {
		const onFocus = (e: FocusEvent) => {
			waiting.current = null
			letGo()
			letGo = () => {}
			const el = e.target
			const id = el instanceof HTMLElement && idOf(el)
			// Not when React puts it back on the same story after moving its card
			if (!isOurs && id !== focused.current?.id) movedOn.current = null
			if (!id) {
				focused.current = null
				return
			}
			lost.current = null
			// Back on the same story, as with its window or after React moved its card, it keeps what it had. Never the browser's
			// own :focus-visible, which says yes after typing in a field and a click
			const was = focused.current
			if (was?.id === id ? was.isRinged : !isOurs && cameByKey()) ring(el)
			focused.current = {
				id,
				el,
				title: (el.getAttribute('aria-label') ?? '').replace(/^(Story:|Open|Close) /, ''),
				order: idsIn(el.closest('[data-lane]')),
				isRinged: isRinged(el),
			}
		}
		// The hand is on the mouse now
		const onPointer = () => {
			if (!focused.current) return
			focused.current.isRinged = false
			focused.current.el.removeAttribute('data-ringed')
		}
		document.addEventListener('focusin', onFocus)
		window.addEventListener('pointerdown', onPointer, true)
		return () => {
			letGo()
			document.removeEventListener('focusin', onFocus)
			window.removeEventListener('pointerdown', onPointer, true)
		}
	}, [])

	useEffect(() => {
		const move = (step: Step): boolean => {
			const at = document.activeElement?.closest<HTMLElement>('[data-stop]')
			const from = at && idOf(at)
			if (!at || !from) {
				const was = lost.current
				lost.current = null
				const near = was && neighbour(was.order, was.id, id => cardOf(id) !== null, step)
				const start = near ? cardOf(near) : firstInView()
				if (start) goTo(start)
				return start !== null
			}
			const isAcross = step === 'left' || step === 'right'
			const lanes = shownLanes().map(stopsIn)
			const places = lanes.map(stops =>
				stops.map((s): Stop => ({ id: idOf(s), top: isAcross ? s.getBoundingClientRect().top : 0 })),
			)
			const to = stepFrom(places, from, step)
			if (!to) return false
			if (to.id === null) {
				const lane = lanes.find(stops => stops.includes(at)) ?? []
				const more = lane[lane.indexOf(at) + 1]
				waiting.current = from
				if (more?.getAttribute('aria-disabled') !== 'true') more?.click()
				return true
			}
			const card = cardOf(to.id)
			if (card) goTo(card)
			return card !== null
		}
		const press = (key: string): boolean => {
			const on = focused.current
			if (!on) return false
			if (!isInView(on.el)) {
				// Scrolled away: shown first, and pressed by the next key
				on.el.scrollIntoView({ block: 'nearest' })
				return true
			}
			return latestPress.current(on.el, on.id, on.title, key)
		}
		const onKeyDown = (e: KeyboardEvent) => {
			waiting.current = null
			if (latest.current.isDragging) return
			const onStory = focused.current?.isRinged === true && document.activeElement === focused.current.el
			const button = onStory && singleKeysOn() ? buttonKeyOf(e) : null
			// By when it was pressed: a slow page can get to it late. To backlog again and again is meant
			const { key: movedBy = '', seenAt = 0 } = movedOn.current ?? {}
			const isTooSoon = e.timeStamp < seenAt && !(button === 'p' && movedBy === 'p')
			if (button && isTooSoon) e.preventDefault()
			else if (button && press(button)) e.preventDefault()
			if (onStory && !e.repeat && isCommand(e, 'c') && document.getSelection()?.isCollapsed !== false) {
				const number = focused.current?.el.dataset.card
				if (number && number !== '0') {
					e.preventDefault()
					latest.current.copyNumber(number)
				}
			}
			const step = stepOf(e, { onStory, singleKeys: singleKeysOn() })
			if (step) movedOn.current = null
			// Even at the end of a list, or the page would scroll from under it
			if (step && (move(step) || onStory)) e.preventDefault()
		}
		// What was pressed came to nothing if they go on; the box that asks why is still part of a reject
		const forget = (e: Event) => {
			const isAsking = e.target instanceof Element && e.target.closest('[data-reject]') !== null
			if (isAsking && !(e instanceof KeyboardEvent && e.key === 'Escape')) return
			pressed.current = null
		}
		window.addEventListener('keydown', forget, true)
		window.addEventListener('pointerdown', forget, true)
		window.addEventListener('keydown', onKeyDown)
		return () => {
			window.removeEventListener('keydown', forget, true)
			window.removeEventListener('pointerdown', forget, true)
			window.removeEventListener('keydown', onKeyDown)
		}
	}, [])

	// After every change to the board, before it is painted
	useLayoutEffect(() => {
		const isNew = changing.filter(id => !changed.current.has(id))
		changed.current = new Set(changing)
		if (pressed.current && isNew.includes(pressed.current.id)) {
			latest.current.say(pressed.current.label)
			pressed.current = null
		}
		if (waiting.current) {
			const from = cardOf(waiting.current)
			const lane = from?.closest('[data-lane]')
			const stops = lane ? stopsIn(lane) : []
			const next = from && stops[stops.indexOf(from) + 1]
			if (next && idOf(next)) goTo(next)
		}
		// A move by keyboard puts the focus back itself
		if (isDragging) focused.current = null
		const was = focused.current
		if (!was) return
		const isLeft = !was.el.isConnected && document.activeElement === document.body
		if (!isLeft && document.activeElement !== was.el) {
			focused.current = null
			return
		}
		// Only clicked: in Safari a click on a story's button focuses the story, and that is no reason to go anywhere
		if (isLeft && !was.isRinged) {
			focused.current = null
			lost.current = was
			return
		}
		const card = isLeft ? cardOf(was.id) : was.el
		const order = idsIn((card ?? was.el).closest('[data-lane]'))
		if (was.isRinged && isNew.includes(was.id) && hasMoved(was.order, order, was.id)) {
			// Moved from here, so on to the next one
			const next = neighbour(was.order, was.id, id => cardOf(id) !== null)
			const to = next === null ? card : cardOf(next)
			if (to && to !== card) {
				const moved = { key: lastKey.current, seenAt: Infinity }
				movedOn.current = moved
				// Two frames on, the first has been drawn
				requestAnimationFrame(() =>
					requestAnimationFrame(() => {
						moved.seenAt = performance.now() + SEEN_MS
					}),
				)
			}
			if (to) return goTo(to)
		}
		if (!isLeft) {
			focused.current = { ...was, order }
			return
		}
		if (card) return focusOurs(card)
		focused.current = null
		lost.current = was
		latest.current.say(`${was.title} is no longer here`)
	})

	return {
		press: (storyId, key) => {
			const card = cardOf(storyId)
			if (!card) return
			goTo(card)
			pressButton(card, storyId, focused.current?.title ?? '', key)
		},
	}
}
