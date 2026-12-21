import { useEffect } from 'react'
import { useBlocker } from 'react-router'

const SAVE_WAIT_MS = 3000

/** Asks before leaving with unsaved changes. A save on its way is waited for first, for a few seconds. */
export function useLeaveGuard(unsaved: boolean, saving: boolean) {
	const blocker = useBlocker(unsaved)
	useEffect(() => {
		if (blocker.state !== 'blocked') return
		const ask = (question: string) => (confirm(question) ? blocker.proceed() : blocker.reset())
		if (saving) {
			const timer = setTimeout(() => ask('Still saving. Leave anyway?'), SAVE_WAIT_MS)
			return () => clearTimeout(timer)
		}
		if (unsaved) ask('Leave without saving your changes?')
		else blocker.proceed()
	}, [blocker, unsaved, saving])

	useEffect(() => {
		if (!unsaved) return
		const ask = (event: BeforeUnloadEvent) => event.preventDefault()
		window.addEventListener('beforeunload', ask)
		return () => window.removeEventListener('beforeunload', ask)
	}, [unsaved])
}
