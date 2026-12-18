import type { LoaderFunctionArgs } from 'react-router'
import { data } from 'react-router'
import { requireApiUser } from '~/utils/api-auth.server'
import { getPrisma } from '~/utils/db.server'

interface ProjectInfo {
	id: string
	name: string
	role: string
}

interface GetProjectsResponse {
	projects: ProjectInfo[]
}

export async function loader({ request, context }: LoaderFunctionArgs) {
	try {
		const apiUser = await requireApiUser(request, context)
		const prisma = getPrisma({ context })

		// Every project the key's user is a member of, with their role
		const memberships = await prisma.projectMember.findMany({
			where: { userId: apiUser.id },
			select: { role: true, project: { select: { id: true, name: true } } },
			orderBy: { project: { createdAt: 'desc' } },
		})

		const response: GetProjectsResponse = {
			projects: memberships.map(m => ({ id: m.project.id, name: m.project.name, role: m.role })),
		}

		return data(response, {
			headers: {
				'Content-Type': 'application/json',
			},
		})
	} catch (error) {
		// 401/429 from the auth helper are already the intended response.
		if (error instanceof Response) throw error
		console.error('Error fetching projects:', error)
		return data(
			{
				error: error instanceof Error ? error.message : 'Internal server error',
			},
			{ status: 500 },
		)
	}
}
