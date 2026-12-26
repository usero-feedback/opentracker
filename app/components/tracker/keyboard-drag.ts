import { closestCorners, KeyboardCode, type CollisionDetection, type KeyboardCoordinateGetter, type Over } from '@dnd-kit/core'
import { useEffect, useRef } from 'react'
import { isComposing, isPlainKey, keyOf } from '~/hooks/use-keyboard-shortcut'

export interface DropCard {
	id: string
	top: number
}

/** A column on screen: its drop area's id and its cards, top to bottom. */
export interface DropColumn {
	id: string
	cards: readonly DropCard[]
}

// Space moves a card, so Enter is left to open it
export const boardKeyboardCodes = {
	start: [KeyboardCode.Space],
	cancel: [KeyboardCode.Esc],
	end: [KeyboardCode.Space, KeyboardCode.Enter, KeyboardCode.Tab],
}

/** Where an arrow key takes the picked up card next: another card, or a column for its end. Null stays put. */
export function nextDropTarget(code: string, picked: string, over: string, columns: readonly DropColumn[]): string | null {
	const at = columns.findIndex(c => c.id === over || c.cards.some(card => card.id === over))
	if (at === -1) return null
	const { id, cards } = columns[at]
	const index = over === id ? cards.length : cards.findIndex(card => card.id === over)
	if (code === KeyboardCode.Up) return cards[index - 1]?.id ?? null
	if (code === KeyboardCode.Down) {
		const below = cards[index + 1]
		if (below) return below.id
		// A card from another column drops above the one it is over, so the end is a step of its own
		return index === cards.length || cards.some(card => card.id === picked) ? null : id
	}
	const beside = columns[at + (code === KeyboardCode.Left ? -1 : 1)]
	if (!beside) return null
	if (beside.cards.some(card => card.id === picked)) return picked
	const top = cards[index]?.top ?? cards.at(-1)?.top ?? 0
	const level = [...beside.cards].sort((a, b) => Math.abs(a.top - top) - Math.abs(b.top - top))
	return level[0]?.id ?? beside.id
}

let pointerLast = false

/** The mouse or a finger was used last, so a Space is meant to scroll and the focus is not ours to move. */
export const usedPointerLast = () => pointerLast

let movedByKey = false

/** What moves or gives back the focus. Not Shift or Cmd by themselves, nor Cmd+Tab, which leaves the window. */
function movesFocus(e: KeyboardEvent): boolean {
	if (isComposing(e)) return false
	if (e.key === 'Tab') return !e.metaKey && !e.ctrlKey
	if (['Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return true
	return isPlainKey(e) && ['j', 'k'].includes(keyOf(e))
}

/** The last step anywhere was a key, with no press of the mouse since. */
export const cameByKey = () => movedByKey

/** The ring says the keys act here. It is only for someone who came by key: a stray one after a click must do nothing. */
export const isRinged = (el: HTMLElement) => el.hasAttribute('data-ringed')

/** Puts it on what has the focus, until that moves on. */
export function ring(el: HTMLElement): void {
	if (isRinged(el)) return
	el.setAttribute('data-ringed', '')
	el.addEventListener('blur', () => el.removeAttribute('data-ringed'), { once: true })
}

export function focusRinged(el: HTMLElement): void {
	ring(el)
	el.focus({ preventScroll: true })
	if (document.activeElement !== el) el.removeAttribute('data-ringed')
}

/** Focuses a card, with the ring for someone who came by key. */
export function focusCard(card: HTMLElement | null | undefined): void {
	if (!card) return
	if (movedByKey) focusRinged(card)
	else card.focus({ preventScroll: true })
}

/** Picks up a card as Space on it would, however that was asked for. */
export function pickUpByKeyboard(card: HTMLElement): void {
	pointerLast = false
	card.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: KeyboardCode.Space, bubbles: true, cancelable: true }))
}

/** Puts a story picked up by keyboard back once the person goes on to anything else. */
export function useKeyboardDragCancel(moving: boolean) {
	useEffect(() => {
		const onPointer = () => {
			pointerLast = true
			movedByKey = false
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.isTrusted && movesFocus(event)) movedByKey = true
			// Not the Escape sent below, which no one pressed
			if (event.isTrusted && event.code !== KeyboardCode.Space) pointerLast = false
		}
		window.addEventListener('pointerdown', onPointer, true)
		window.addEventListener('keydown', onKey, true)
		return () => {
			window.removeEventListener('pointerdown', onPointer, true)
			window.removeEventListener('keydown', onKey, true)
		}
	}, [])

	useEffect(() => {
		if (!moving) return
		// Only the code: dnd-kit cancels on it, while an open story, which reads the key, stays open
		const cancel = () => document.dispatchEvent(new KeyboardEvent('keydown', { code: KeyboardCode.Esc }))
		window.addEventListener('pointerdown', cancel, true)
		window.addEventListener('focusin', cancel)
		return () => {
			window.removeEventListener('pointerdown', cancel, true)
			window.removeEventListener('focusin', cancel)
		}
	}, [moving])
}

/** Gives the focus back to what was moved by keyboard, unless the person has gone on to something else. */
export function refocusMoved(find: () => HTMLElement | null | undefined, onDialog?: () => void) {
	if (pointerLast) return
	requestAnimationFrame(() => {
		const el = document.activeElement === document.body ? find() : null
		if (el) {
			focusCard(el)
			el.scrollIntoView({ block: 'nearest' })
		} else if (document.activeElement?.closest('[role="dialog"]')) onDialog?.()
	})
}

const ARROWS: readonly string[] = [KeyboardCode.Up, KeyboardCode.Down, KeyboardCode.Left, KeyboardCode.Right]

/** Arrow keys step a picked up card from card to card; the pointer drops wherever it is. */
export function useKeyboardDrag(columnOf: (id: string) => 'current' | 'icebox' | null) {
	const target = useRef<string | null>(null)

	const coordinateGetter: KeyboardCoordinateGetter = (event, { active, context }) => {
		if (!ARROWS.includes(event.code)) return
		event.preventDefault()
		const { collisionRect, droppableContainers, droppableRects } = context
		if (!collisionRect) return
		// A hidden column measures nothing
		const spots = droppableContainers
			.getEnabled()
			.map(container => ({ id: String(container.id), rect: droppableRects.get(container.id) }))
			.flatMap(({ id, rect }) => (rect && rect.width > 0 ? [{ id, top: rect.top }] : []))
			.sort((a, b) => a.top - b.top)
		const columns = (['current', 'icebox'] as const).flatMap(column => {
			const id = `${column}-column`
			const cards = spots.filter(spot => spot.id !== id && columnOf(spot.id) === column)
			return cards.length > 0 || spots.some(spot => spot.id === id) ? [{ id, cards }] : []
		})

		const picked = String(active)
		const next = nextDropTarget(event.code, picked, target.current ?? picked, columns)
		const last = columns.find(c => c.id === next)?.cards.at(-1)
		const rect = next === null ? undefined : droppableRects.get(last?.id ?? next)
		if (next === null || !rect) return
		target.current = next
		if (last) return { x: rect.left, y: rect.bottom }
		// Moving down its own column it takes the space the others leave below them
		const own = columns.find(c => c.cards.some(card => card.id === picked))?.cards ?? []
		const isBelow = own.findIndex(card => card.id === next) > own.findIndex(card => card.id === picked)
		return { x: rect.left, y: isBelow ? rect.bottom - collisionRect.height : rect.top }
	}

	const collisionDetection: CollisionDetection = args =>
		args.pointerCoordinates ? closestCorners(args) : [{ id: target.current ?? args.active.id }]

	// dnd-kit's own `over` is a render behind, so a quick arrow then Space would drop one step short
	const overId = (over: Over) => target.current ?? String(over.id)
	// After the drop has been announced too
	const reset = () =>
		queueMicrotask(() => {
			target.current = null
		})
	return { coordinateGetter, collisionDetection, overId, reset }
}
