import type { ActionFunctionArgs } from 'react-router'
import { DRIFT_REPORT_MAX_BYTES, DriftReport } from '~/live/board-drift'
import { takesDriftReports } from '~/live/patching'
import { checkRateLimit } from '~/mcp/rateLimit'
import { deserialise } from '~/utils/deserialise'
import { openBoard } from '~/utils/open-board.server'

const PER_PERSON_A_MINUTE = 2
// Whoever sends them, so a mistake on every board at once doesn't fill the log
const PER_MINUTE = 10

const refuse = (status: number) => new Response(null, { status })

// A patched board that a full load proved wrong: field names and counts, logged as an error so it reaches Sentry
export const action = async ({ params, request, context }: ActionFunctionArgs): Promise<Response> => {
	const projectId = params.projectId
	if (!projectId || !takesDriftReports()) return refuse(404)
	if (request.method !== 'POST') return refuse(405)
	// Before any of it is read; one that doesn't say its size is refused too
	const size = Number(request.headers.get('Content-Length') ?? NaN)
	if (!(size > 0 && size <= DRIFT_REPORT_MAX_BYTES)) return refuse(413)
	const report = await deserialise(request, DriftReport).catch(() => null)
	if (!report) return refuse(400)

	const { user, access } = await openBoard(request, context, projectId, prisma =>
		prisma.project.findUnique({ where: { id: projectId }, select: { isPublic: true } }),
	)
	// Anyone can open a public board, but only its team can write to our log
	if (!access || !user || access === 'public') return refuse(404)
	const isAllowed = checkRateLimit(`drift:${user.id}`, PER_PERSON_A_MINUTE).allowed && checkRateLimit('drift', PER_MINUTE).allowed
	if (!isAllowed) return refuse(429)

	const { fields, changed, extra, missing } = report
	const counts = `${changed} changed, ${extra} extra, ${missing} missing`
	console.error(`Patched board was wrong (projectId=${projectId}): ${[...new Set(fields)].join(', ') || 'stories'}; ${counts}`)
	return new Response(null, { status: 204 })
}
