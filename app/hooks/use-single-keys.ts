import { useSyncExternalStore } from 'react'

const STORED = 'single-keys'
const listeners = new Set<() => void>()
// For a browser that keeps nothing
let unstored: boolean | null = null

/** Whether one letter by itself does something. On unless this browser has turned it off. */
export function singleKeysOn(): boolean {
	if (unstored !== null) return unstored
	try {
		return localStorage.getItem(STORED) !== 'off'
	} catch {
		return true
	}
}

export function setSingleKeys(on: boolean): void {
	try {
		if (on) localStorage.removeItem(STORED)
		else localStorage.setItem(STORED, 'off')
		unstored = null
	} catch {
		unstored = on
	}
	for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener)
	// Turned off in another tab
	window.addEventListener('storage', listener)
	return () => {
		listeners.delete(listener)
		window.removeEventListener('storage', listener)
	}
}

export const useSingleKeys = (): boolean => useSyncExternalStore(subscribe, singleKeysOn, () => true)
