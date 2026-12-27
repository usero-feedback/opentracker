import { useEffect } from 'react'
import { singleKeysOn } from './use-single-keys'

export type KeyPress = Pick<
	KeyboardEvent,
	'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'defaultPrevented' | 'isComposing' | 'keyCode'
> & {
	target: EventTarget | null
	composedPath?: () => EventTarget[]
}

const NOT_TYPED_IN = ['checkbox', 'radio', 'button', 'submit', 'reset']

export function isTypingTarget(target: EventTarget | null): boolean {
	if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
	if (target instanceof HTMLInputElement && !NOT_TYPED_IN.includes(target.type)) return true
	return (
		target.isContentEditable ||
		['TEXTAREA', 'SELECT'].includes(target.tagName) ||
		// An open Radix Select is a listbox, where typing jumps to an option
		target.closest('[role="dialog"], [role="listbox"], [role="menu"]') !== null
	)
}

/** The Latin letter of the key pressed, whatever alphabet it types in; other keys as they are. */
export function keyOf({ key, code }: Pick<KeyPress, 'key' | 'code'>): string {
	const letter = /^\p{L}$/u.test(key) && !/^[a-z]$/i.test(key) ? /^Key([A-Z])$/.exec(code)?.[1] : undefined
	return (letter ?? key).toLowerCase()
}

/** Composing a character: the keys are the input method's. Safari ends one with 229 and isComposing already false. */
export const isComposing = (e: Pick<KeyPress, 'isComposing' | 'keyCode'>): boolean => e.isComposing || e.keyCode === 229

/** A key pressed by itself, outside any field, list or dialog, that nothing else has used. Shift is the caller's to check. */
export function isPlainKey(e: KeyPress): boolean {
	if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isComposing(e)) return false
	// The feedback widget's fields sit in a shadow root, which hides them from the event's own target
	return !isTypingTarget(e.composedPath?.()[0] ?? e.target)
}

// Plain key only: Cmd+A must still select all, and typing anywhere must never trigger it
export function matchesShortcut(e: KeyPress, key: string): boolean {
	if (e.repeat || !isPlainKey(e)) return false
	// Shift+A is another shortcut than a; ? and / may need Shift to type
	if (/^[a-z]$/i.test(key) && e.shiftKey) return false
	return keyOf(e) === key.toLowerCase()
}

/** Runs on one plain key, unless single keys are turned off. */
export function useKeyboardShortcut(key: string, callback: () => void) {
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (!singleKeysOn() || !matchesShortcut(e, key)) return
			e.preventDefault()
			callback()
		}

		window.addEventListener('keydown', handleKeyDown)
		return () => window.removeEventListener('keydown', handleKeyDown)
	}, [key, callback])
}
