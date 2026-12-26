import type { LoaderFunctionArgs } from 'react-router'
import type { ProjectName } from '~/live/project-names'
import { getPrisma } from '~/utils/db.server'
import { claimedUserId, getUser } from '~/utils/session.server'

/** Your projects by name, the last changed first, for going straight from one board to another. */
export const loader = async ({ request, context }: LoaderFunctionArgs) => {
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
	const names: ProjectName[] = user ? memberships.map(m => m.project) : []
	return Response.json(names, { headers: { 'Cache-Control': 'private, no-store' } })
}
