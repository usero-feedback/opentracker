import type { AppLoadContext } from 'react-router'
import { boardAccess } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { getUser } from '~/utils/session.server'

const LIVE_PATH = /^\/tracker\/([^/]+)\/live$/

export function liveSocketProjectId(pathname: string): string | null {
	return LIVE_PATH.exec(pathname)?.[1] ?? null
}

/** Opens a board's live socket after the board loader's own check: the owner, or anyone on a public board. */
export async function handleLiveSocket(request: Request, context: AppLoadContext, projectId: string): Promise<Response> {
	if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 })
	// Browsers send cookies on cross-site socket opens, so only our own pages may open one.
	const origin = request.headers.get('Origin')
	// The Host header, since vite dev hands the Worker a portless URL
	const host = request.headers.get('Host') ?? new URL(request.url).host
	// `Origin: null` (sandboxed iframe, file://) doesn't parse and is refused too
	if (origin !== null && (!URL.canParse(origin) || new URL(origin).host !== host)) {
		return new Response('Forbidden', { status: 403 })
	}

	const [user, project] = await Promise.all([
		getUser(request, context),
		getPrisma({ context }).project.findUnique({ where: { id: projectId }, select: { userId: true, isPublic: true } }),
	])
	const access = boardAccess(project, user?.id ?? null)
	if (!access) return new Response('Project not found', { status: 404 })

	const url = new URL('https://board-live/socket')
	url.searchParams.set('access', access)
	const live = context.cloudflare.env.BOARD_LIVE
	// A fresh URL so the object reads access only from us; the visitor's headers ride along for the upgrade and are ignored.
	return live.get(live.idFromName(projectId)).fetch(new Request(url, request))
}
