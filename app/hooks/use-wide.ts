import { useSyncExternalStore } from 'react'

// Tailwind's md, where the board has its sidebar and the search box its own bar
const WIDE = '(min-width: 768px)'

function subscribe(listener: () => void): () => void {
	const query = window.matchMedia(WIDE)
	query.addEventListener('change', listener)
	return () => query.removeEventListener('change', listener)
}

/** Not a phone. False until the page has loaded. */
export const useWide = (): boolean =>
	useSyncExternalStore(
		subscribe,
		() => window.matchMedia(WIDE).matches,
		() => false,
	)
