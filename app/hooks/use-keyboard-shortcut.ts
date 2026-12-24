import { useEffect } from 'react'

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'repeat' | 'defaultPrevented'> & {
	shiftKey?: boolean
	target: EventTarget | null
}

interface ShortcutOptions {
	/** With Cmd or Ctrl, and never Shift, as in Cmd+Z */
	mod?: boolean
}

/** A field, or an open dialog or list that takes keys. */
export function isTypingTarget(target: EventTarget | null): boolean {
	if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
	return (
		target.isContentEditable ||
		['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
		// An open Radix Select is a listbox, where typing jumps to an option
		target.closest('[role="dialog"], [role="listbox"]') !== null
	)
}

// Plain key only, unless asked for one with Cmd or Ctrl: Cmd+A must still select all, and typing anywhere must never trigger it
export function matchesShortcut(e: ShortcutEvent, key: string, { mod = false }: ShortcutOptions = {}): boolean {
	if (e.defaultPrevented || e.repeat || e.altKey || (e.metaKey || e.ctrlKey) !== mod) return false
	if (mod && e.shiftKey) return false
	if (isTypingTarget(e.target)) return false
	return e.key.toLowerCase() === key.toLowerCase()
}

export function useKeyboardShortcut(key: string, callback: () => void, { mod = false }: ShortcutOptions = {}) {
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (!matchesShortcut(e, key, { mod })) return
			e.preventDefault()
			callback()
		}

		window.addEventListener('keydown', handleKeyDown)
		return () => window.removeEventListener('keydown', handleKeyDown)
	}, [key, callback, mod])
}
