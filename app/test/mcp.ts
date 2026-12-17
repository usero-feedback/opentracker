import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import type { McpContext, McpToolDefinition, McpToolResult } from '~/mcp/types'
import { testContext } from './context'

/** Backed by a real ApiKey row, since a story the tool starts records the key. */
export async function mcpContext(
	prisma: PrismaClient,
	user: { id: string; email: string },
	keyName = 'test',
): Promise<McpContext> {
	const key = await prisma.apiKey.create({
		data: { userId: user.id, name: keyName, keyHash: crypto.randomUUID(), prefix: 'lt_test' },
		select: { id: true, name: true },
	})
	return {
		context: testContext(null),
		prisma,
		request: new Request('http://localhost/mcp', { method: 'POST' }),
		user: { ...user, apiKey: key },
		dashboardUrl: 'http://localhost',
	}
}

/** Parses raw arguments the way the MCP server does (strict, with defaults), then runs the tool. */
export function runTool(tool: McpToolDefinition, raw: Record<string, unknown>, ctx: McpContext): Promise<McpToolResult> {
	return tool.handler(z.object(tool.inputSchema).strict().parse(raw), ctx)
}

const Ok = z.object({ ok: z.record(z.string(), z.unknown()) })

/** The ok payload of a tool result; fails the test with the tool's error text otherwise. */
export function okOf(result: McpToolResult): Record<string, unknown> {
	if ('error' in result) throw new Error(`tool error: ${result.error}`)
	return Ok.parse(result).ok
}

export function errorOf(result: McpToolResult): string {
	if ('ok' in result) throw new Error(`expected an error, got ${JSON.stringify(result.ok)}`)
	return result.error
}
