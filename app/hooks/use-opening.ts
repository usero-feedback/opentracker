import { useEffect, useState } from 'react'
import { useNavigation, type Location } from 'react-router'

// A page that arrives sooner than this shows no frame first
const FRAME_AFTER_MS = 150

/** The page a click is opening, and whether it has taken long enough to show its frame. */
export function useOpening(): { to: Location | null; late: boolean } {
	const { state, location } = useNavigation()
	const to = state === 'loading' ? location : null
	const [lateKey, setLateKey] = useState<string | null>(null)
	const key = to?.key ?? null
	useEffect(() => {
		if (key === null) return
		const timer = setTimeout(() => setLateKey(key), FRAME_AFTER_MS)
		return () => clearTimeout(timer)
	}, [key])
	return { to, late: key !== null && lateKey === key }
}
