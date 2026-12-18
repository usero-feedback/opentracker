import { redirect, type LoaderFunctionArgs } from 'react-router'
import { boardAccess, canEdit, membershipOf } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { EXPORT_PROJECT_SELECT, exportJsonFileName, projectExportStream } from '~/utils/project-export/export.server'
import { getLoginRedirectString, getUser } from '~/utils/session.server'

// Resource route: an owner or member downloads the whole project, history included, as one JSON file streamed a page at a time
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const user = await getUser(request, context)
	if (!user) throw redirect(getLoginRedirectString(request))
	const projectId = params.projectId ?? ''

	const prisma = getPrisma({ context })
	const project = await prisma.project.findUnique({
		where: { id: projectId },
		select: { ...EXPORT_PROJECT_SELECT, members: membershipOf(user.id) },
	})
	if (!project || !canEdit(boardAccess(project))) throw new Response('Project not found', { status: 404 })

	const now = new Date()
	return new Response(projectExportStream(prisma, project, now), {
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Content-Disposition': `attachment; filename="${exportJsonFileName(project.name, now)}"`,
			'Cache-Control': 'private, no-store',
		},
	})
}
