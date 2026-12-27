import { z } from 'zod'

const ProjectNames = z.array(z.object({ id: z.string(), name: z.string() }))
export type ProjectName = z.infer<typeof ProjectNames>[number]

const GIVE_UP_MS = 20_000

/**
 * Your projects by name, or null when they did not come. A plain request: a fetcher would first load the route's own file, and
 * reload the whole page if that is gone, as after a deploy.
 */
export async function fetchProjectNames(): Promise<ProjectName[] | null> {
	try {
		const res = await fetch('/tracker/names', { signal: AbortSignal.timeout(GIVE_UP_MS) })
		return res.ok ? ProjectNames.parse(await res.json()) : null
	} catch {
		return null
	}
}
