import { useContext, useEffect } from 'react'
import { preloadModule } from 'react-dom'
import { UNSAFE_FrameworkContext } from 'react-router'

const always = () => true

/**
 * Loads a route's code before its first use. Not <PrefetchPageLinks>: it also runs the script, and reloads this page, again and
 * again, if that fails.
 */
export function usePreloadedRoute(id: string, isWanted: () => boolean = always): void {
	const manifest = useContext(UNSAFE_FrameworkContext)?.manifest
	useEffect(() => {
		const route = manifest?.routes[id]
		if (!route || !isWanted()) return
		for (const href of [route.module, ...(route.imports ?? [])]) preloadModule(href, { as: 'script' })
	}, [manifest, id, isWanted])
}
