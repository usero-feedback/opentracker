import { useEffect, useLayoutEffect, useRef } from 'react'
import { singleKeysOn } from '~/hooks/use-single-keys'
import { hasMoved, neighbour, stepFrom, stepOf, type Step, type Stop } from './board-steps'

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

export function goTo(card: HTMLElement): void {
	card.focus({ preventScroll: true })
	card.scrollIntoView({ block: 'nearest' })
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
	/** The ring showed before this key. Chrome draws it on the first key after a click, too late to have been seen */
	isRinged: boolean
}

interface BoardFocus {
	/** A story is being moved, and the keys are that move's */
	isDragging: boolean
	/** Stories whose place or state changed here, not yet saved */
	changing: readonly string[]
	/** For a screen reader */
	say: (note: string) => void
}

/**
 * Moves the keyboard from story to story, and keeps it on the same one as the board changes around it.
 * A story someone else takes away leaves nothing focused, so the next key can't land on its neighbour.
 */
export function useBoardFocus({ isDragging, changing, say }: BoardFocus): void {
	const focused = useRef<Focused | null>(null)
	const lost = useRef<Focused | null>(null)
	/** Waits for the stories a "Show more" brings */
	const waiting = useRef<string | null>(null)
	const changed = useRef<ReadonlySet<string>>(new Set())
	const dragging = useRef(isDragging)
	dragging.current = isDragging

	useEffect(() => {
		const onFocus = (e: FocusEvent) => {
			waiting.current = null
			const el = e.target
			const id = el instanceof HTMLElement && idOf(el)
			if (!id) {
				focused.current = null
				return
			}
			lost.current = null
			focused.current = {
				id,
				el,
				title: (el.getAttribute('aria-label') ?? '').replace(/^(Story:|Open|Close) /, ''),
				order: idsIn(el.closest('[data-lane]')),
				isRinged: el.matches(':focus-visible'),
			}
		}
		document.addEventListener('focusin', onFocus)
		return () => document.removeEventListener('focusin', onFocus)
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
		const onKeyDown = (e: KeyboardEvent) => {
			waiting.current = null
			if (dragging.current) return
			const onStory = focused.current?.isRinged === true && document.activeElement === focused.current.el
			const step = stepOf(e, { onStory, singleKeys: singleKeysOn() })
			// Even at the end of a list, or the page would scroll from under it
			if (step && (move(step) || onStory)) e.preventDefault()
			if (focused.current) focused.current.isRinged = focused.current.el.matches(':focus-visible')
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [])

	const latestSay = useRef(say)
	latestSay.current = say
	// After every change to the board, before it is painted
	useLayoutEffect(() => {
		const isNew = changing.filter(id => !changed.current.has(id))
		changed.current = new Set(changing)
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
		const card = isLeft ? cardOf(was.id) : was.el
		const order = idsIn((card ?? was.el).closest('[data-lane]'))
		if (isNew.includes(was.id) && hasMoved(was.order, order, was.id)) {
			// Moved from here, so on to the next one
			const next = neighbour(was.order, was.id, id => cardOf(id) !== null)
			const to = next === null ? card : cardOf(next)
			if (to) return goTo(to)
		}
		if (!isLeft) {
			focused.current = { ...was, order }
			return
		}
		if (card) return card.focus({ preventScroll: true })
		focused.current = null
		lost.current = was
		latestSay.current(`${was.title} is no longer here`)
	})
}
