import type { ActionFunctionArgs } from 'react-router'
import { DRIFT_REPORT_MAX_BYTES, DriftReport } from '~/live/board-drift'
import { servesPatches } from '~/live/patching'
import { checkRateLimit } from '~/mcp/rateLimit'
import { deserialise } from '~/utils/deserialise'
import { openBoard } from '~/utils/open-board.server'

// Each is for one Worker isolate: a cap across all of them would need storage
const PER_PERSON_A_MINUTE = 2
// Well under everyone's, so no one project uses that up
const PER_PROJECT_A_MINUTE = 2
// Whoever sends them, so a mistake on every board at once doesn't fill the log
const PER_MINUTE = 10

/** Always the same words, as Sentry groups by them. What differs goes in the cause, which it keeps as a detail. */
const MESSAGE = 'A patched board was wrong'

const refuse = (status: number) => new Response(null, { status })

// Without this, opening the address is an error to React Router, which anyone could fill Sentry with
export const loader = () => refuse(404)

// A patched board that a full load proved wrong: field names and counts, logged as an error so it reaches Sentry
export const action = async ({ params, request, context }: ActionFunctionArgs): Promise<Response> => {
	const projectId = params.projectId
	if (!projectId || !servesPatches(projectId)) return refuse(404)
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
	// In this order, so a report refused for its own sender or project takes nothing from the others
	const isAllowed =
		checkRateLimit(`drift:${user.id}`, PER_PERSON_A_MINUTE).allowed &&
		checkRateLimit(`drift-project:${projectId}`, PER_PROJECT_A_MINUTE).allowed &&
		checkRateLimit('drift', PER_MINUTE).allowed
	if (!isAllowed) return refuse(429)

	const fields = [...new Set(report.fields)].sort()
	console.error(new Error(MESSAGE, { cause: JSON.stringify({ projectId, ...report, fields }) }))
	return new Response(null, { status: 204 })
}
