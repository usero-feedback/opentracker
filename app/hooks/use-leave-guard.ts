import { useEffect } from 'react'
import { useBlocker } from 'react-router'

/** Asks before leaving with unsaved changes. A save on its way is waited for first. */
export function useLeaveGuard(unsaved: boolean, saving: boolean) {
	const blocker = useBlocker(unsaved)
	useEffect(() => {
		if (blocker.state !== 'blocked' || saving) return
		if (!unsaved || confirm('Leave without saving your changes?')) blocker.proceed()
		else blocker.reset()
	}, [blocker, unsaved, saving])

	useEffect(() => {
		if (!unsaved) return
		const ask = (event: BeforeUnloadEvent) => event.preventDefault()
		window.addEventListener('beforeunload', ask)
		return () => window.removeEventListener('beforeunload', ask)
	}, [unsaved])
}
