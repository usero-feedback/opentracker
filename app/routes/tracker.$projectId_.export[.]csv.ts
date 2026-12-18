import { redirect, type LoaderFunctionArgs } from 'react-router'
import { boardAccess, canEdit, membershipOf } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { CALENDAR_SELECT, projectCalendar } from '~/utils/project-settings'
import { exportFileName, exportPivotalCsv, loadExportStories } from '~/utils/pivotal-import/export.server'
import { getLoginRedirectString, getUser } from '~/utils/session.server'

// Resource route: an owner or member downloads the whole project as a Pivotal-format CSV
export const loader = async ({ params, request, context }: LoaderFunctionArgs) => {
	const user = await getUser(request, context)
	if (!user) throw redirect(getLoginRedirectString(request))
	const projectId = params.projectId ?? ''

	const prisma = getPrisma({ context })
	const project = await prisma.project.findUnique({
		where: { id: projectId },
		select: { isPublic: true, members: membershipOf(user.id), name: true, ...CALENDAR_SELECT },
	})
	if (!project || !canEdit(boardAccess(project))) throw new Response('Project not found', { status: 404 })

	const stories = await loadExportStories(prisma, projectId)
	const url = `${new URL(request.url).origin}/tracker/${projectId}`
	const csv = exportPivotalCsv({ name: project.name, url, calendar: projectCalendar(project) }, stories)
	return new Response(csv, {
		headers: {
			'Content-Type': 'text/csv; charset=utf-8',
			'Content-Disposition': `attachment; filename="${exportFileName(project.name, new Date())}"`,
			'Cache-Control': 'private, no-store',
		},
	})
}
