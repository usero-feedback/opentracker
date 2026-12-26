import type { ClientLoaderFunctionArgs, LoaderFunctionArgs } from 'react-router'
import { getPrisma } from '~/utils/db.server'
import { claimedUserId, getUser } from '~/utils/session.server'

export interface ProjectName {
	id: string
	name: string
}

/** Your projects by name, the last changed first, for going straight from one board to another. */
export const loader = async ({ request, context }: LoaderFunctionArgs): Promise<ProjectName[]> => {
	const claimedId = await claimedUserId(request, context)
	// Read beside the check that the session still stands, which decides whether they are sent
	const [user, memberships] = await Promise.all([
		getUser(request, context),
		getPrisma({ context }).projectMember.findMany({
			where: { userId: claimedId ?? '' },
			orderBy: { project: { updatedAt: 'desc' } },
			select: { project: { select: { id: true, name: true } } },
		}),
	])
	return user ? memberships.map(m => m.project) : []
}

// null when they did not load, so the next opening asks again; thrown, it would replace the board with the error page
export const clientLoader = async ({ request, serverLoader }: ClientLoaderFunctionArgs): Promise<ProjectName[] | null> => {
	try {
		return await serverLoader<typeof loader>()
	} catch (error) {
		if (request.signal.aborted) throw error
		return null
	}
}

// Asked once per board, not again after every save
export const shouldRevalidate = () => false
