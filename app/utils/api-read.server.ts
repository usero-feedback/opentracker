import { data, type LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { requireProjectAccess } from '~/mcp/access'
import type { McpContext, McpToolResult } from '~/mcp/types'
import { requireApiUser } from './api-auth.server'
import { getPrisma } from './db.server'

type ProjectAccess = Extract<Awaited<ReturnType<typeof requireProjectAccess>>, { ok: true }>

/** A REST read of one project: the key, access and data rules of the MCP tools, with HTTP statuses. `errorStatus` is for an error from `read`. */
export async function apiProjectRead(
	{ params, request, context }: LoaderFunctionArgs,
	errorStatus: 400 | 404,
	read: (ctx: McpContext, access: ProjectAccess) => Promise<McpToolResult>,
) {
	try {
		const user = await requireApiUser(request, context)
		const dashboardUrl = new URL(request.url).origin
		const ctx: McpContext = { context, prisma: getPrisma({ context }), request, user, dashboardUrl }
		const access = await requireProjectAccess(ctx, params.projectId ?? '', 'read')
		if (!access.ok) return data({ error: 'Project not found' }, { status: 404 })
		const result = await read(ctx, access)
		return 'error' in result ? data({ error: result.error }, { status: errorStatus }) : data(result.ok)
	} catch (error) {
		// 401 and 429 from the auth helper are already the intended response
		if (error instanceof Response) throw error
		if (error instanceof z.ZodError) return data({ error: 'Validation error', details: error.issues }, { status: 400 })
		console.error('REST read failed:', error)
		return data({ error: 'Internal server error' }, { status: 500 })
	}
}

/** Query parameters as an object; a misspelt one fails a strict schema instead of being ignored. */
export function queryOf(request: Request): Record<string, string> {
	return Object.fromEntries(new URL(request.url).searchParams)
}
