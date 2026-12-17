import { useEffect } from 'react'

type ShortcutEvent = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'repeat' | 'defaultPrevented'> & {
	target: EventTarget | null
}

function isTypingTarget(target: EventTarget | null): boolean {
	if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
	return (
		target.isContentEditable ||
		['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
		// An open Radix Select is a listbox, where typing jumps to an option
		target.closest('[role="dialog"], [role="listbox"]') !== null
	)
}

// Plain key only: Cmd+A must still select all, and typing anywhere must never trigger it
export function matchesShortcut(e: ShortcutEvent, key: string): boolean {
	if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return false
	if (isTypingTarget(e.target)) return false
	return e.key.toLowerCase() === key.toLowerCase()
}

export function useKeyboardShortcut(key: string, callback: () => void) {
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (!matchesShortcut(e, key)) return
			e.preventDefault()
			callback()
		}

		window.addEventListener('keydown', handleKeyDown)
		return () => window.removeEventListener('keydown', handleKeyDown)
	}, [key, callback])
}
