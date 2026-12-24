import { useLayoutEffect, type KeyboardEvent, type RefObject } from 'react'

// Fields on screen, by key. A live update can move a card to another list, which remounts it
const open = new Map<string, number>()
const focused = new Map<string, { start: number; end: number; scrollTop: number }>()
const deleted = new Set<string>()

/** A deleted story has nothing left to save to. */
export const forgetStory = (storyId: string) => deleted.add(storyId)

/** Still on screen, or only just taken off it by a move. */
export const isOpen = (key: string) => open.has(key)

/** Runs onLeave once the field is gone for good, not when its card only moved. */
export function trackOpen(key: string, storyId: string, onLeave: () => void): () => void {
	open.set(key, (open.get(key) ?? 0) + 1)
	return () => {
		open.set(key, (open.get(key) ?? 1) - 1)
		// The moved card mounts in this same commit
		queueMicrotask(() => {
			if (open.get(key) !== 0) return
			open.delete(key)
			if (!deleted.has(storyId)) onLeave()
		})
	}
}

/** The field was being typed in when its card moved. */
export const wasFocused = (key: string) => focused.has(key)

/** Puts the cursor back where it was when a card moves mid-typing. `shown` is whether the field is rendered. */
export function useKeptFocus(key: string, ref: RefObject<HTMLTextAreaElement | HTMLInputElement | null>, shown = true): void {
	useLayoutEffect(() => {
		const field = ref.current
		if (!shown || !field) return
		const was = focused.get(key)
		if (was) {
			focused.delete(key)
			const restore = () => {
				field.focus({ preventScroll: true })
				field.setSelectionRange(was.start, was.end)
				field.scrollTop = was.scrollTop
				field.scrollIntoView({ block: 'nearest' })
			}
			restore()
			// On a phone its tab is only switched to after this commit
			if (document.activeElement !== field) requestAnimationFrame(restore)
		}
		return () => {
			if (document.activeElement !== field) return
			focused.set(key, { start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0, scrollTop: field.scrollTop })
			setTimeout(() => focused.delete(key))
		}
	}, [key, ref, shown])
}

/** Esc in a field undoes that field's edit; it never reaches the card, which would close. */
export function escapeReverts(e: KeyboardEvent<HTMLElement>, revert: () => void) {
	if (e.key !== 'Escape') return false
	e.preventDefault()
	e.stopPropagation()
	revert()
	e.currentTarget.blur()
	return true
}
