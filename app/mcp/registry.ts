import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { checkToolCallRateLimit, MCP_TOOL_CALLS_PER_MINUTE } from './rateLimit'
import { addComment } from './tools/addComment'
import { createEpic } from './tools/createEpic'
import { createLabel } from './tools/createLabel'
import { createProject } from './tools/createProject'
import { createStory } from './tools/createStory'
import { getPlan } from './tools/getPlan'
import { getStory } from './tools/getStory'
import { listEpics } from './tools/listEpics'
import { listLabels } from './tools/listLabels'
import { listProjects } from './tools/listProjects'
import { listStories } from './tools/listStories'
import { moveStory } from './tools/moveStory'
import { myWork } from './tools/myWork'
import { nextStory } from './tools/nextStory'
import { reorderStory } from './tools/reorderStory'
import { updateEpic } from './tools/updateEpic'
import { updateProject } from './tools/updateProject'
import { updateStory } from './tools/updateStory'
import type { McpContext, McpToolDefinition, McpToolResult } from './types'

export const MCP_SERVER_NAME = 'tracker'
/** Bump on every tool change and add a changelog row to docs/mcp.md. */
export const MCP_SERVER_VERSION = '1.22.0'

/** Sent in the initialize result; Claude Code shows the model only tool names until it loads one, so this routes the workflow. */
export const MCP_SERVER_INSTRUCTIONS = `Tracker is a lightweight story board (icebox, backlog, current iteration, done). Auth is an API key from https://tracker.usero.io/profile sent as "Authorization: Bearer lt_...". If a call returns 401, ask the user for a key; there is no signup flow here.

Rules: story ids are the "id" field, not the number. Never invent counts or states; read first, then write. The order of the backlog and the deadlines are the team's plan: suggest a change to them first unless you were asked to make it. Leave delivered, accepted and rejected to the human who reviews, unless asked. Each project has its own point scale: pass only its pointValues from list_projects, and give a bug or chore points only when estimateBugsAndChores is true.

Read: list_projects gives the projectId and your role (owner, member or viewer; a viewer can read but every write is refused). list_stories reads the board in board order (current iteration, backlog, then icebox) with filters, and query takes a whole search in Pivotal Tracker syntax (label:billing state:started "exact phrase"): an id cited in an old commit or PR, its number here or its old Pivotal Tracker id (pivotalId), goes in search and finds the story, accepted, closed or neither. With words in query the best match comes first; when nothing matches, near may hold stories for a close word, which are guesses and not matches. get_story gives one story with its comments and history. Call people by the names they chose (requestedByName, ownerNames, authorName, person), but two can share one, so pass emails. my_work lists your unfinished stories across every project.

Work: when you begin a story call update_story with state "started" (its card shows your API key's name, and a story with no owners becomes yours); when it is done, state "finished" with proofUrl set to the PR or preview URL. A rejected story carries rejectionReason, the reviewer's note on what to change. create_story files a new story into the icebox, or into the current iteration when you pass state; add_comment leaves progress notes. When a story won't be done, update_story state "closed" with a comment takes it off the board, and state "unscheduled" reopens it. A story with blocked true is not ready: blockedReason is a note someone must clear, blockedBy the stories it waits for, which unblock it by being accepted or closed. When work can't start before another story is accepted, set that story's id in blockedBy with update_story. list_labels gives the exact label names to use and create_label adds a missing one. To work the board in a loop, call next_story (it picks and starts the next story, never the same one for two agents), do the work, finish it with proofUrl, and repeat until it returns story: null.

Plan: for "when will it ship", "will it make the deadline" and "what should move" call get_plan: the coming iterations, and every open release against its deadline. A release waits for every story above it, so to bring in a late one move what it doesn't need below it with reorder_story, then call get_plan again and report the new dates. move_story is not for this: it sends a story to another project.

Epics: an epic is a label with a priority; every story with that label is in it, so put a story in an epic by giving it the label. list_epics gives them in priority order with progress and projectedDate; create_epic adds one and update_epic renames, describes or moves it.

Projects: create_project makes a new board you own, private unless isPublic; update_project (owners only) renames one or changes who can see it. People are invited on the board's Members page; iteration length, point scale and velocity are on its Settings page.`

/** One file per tool under ./tools. Adding one without a row in docs/mcp.md fails registry.test.ts. */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
	listProjects,
	listStories,
	myWork,
	getStory,
	getPlan,
	nextStory,
	createStory,
	updateStory,
	reorderStory,
	addComment,
	listLabels,
	createLabel,
	listEpics,
	createEpic,
	updateEpic,
	moveStory,
	createProject,
	updateProject,
]

function toContent(result: McpToolResult) {
	if ('error' in result) return { content: [{ type: 'text' as const, text: result.error }], isError: true }
	return { content: [{ type: 'text' as const, text: JSON.stringify(result.ok, null, 2) }] }
}

async function runTool(tool: McpToolDefinition, args: Record<string, unknown>, ctx: McpContext): Promise<McpToolResult> {
	const limit = checkToolCallRateLimit(ctx.user.id)
	if (!limit.allowed) {
		return {
			error: `Rate limit: more than ${MCP_TOOL_CALLS_PER_MINUTE} tool calls in the last minute. Retry in ${limit.retryAfterSeconds}s.`,
		}
	}
	try {
		return await tool.handler(args, ctx)
	} catch (error) {
		// Expected failures come back as { error }; anything here is a bug or outage.
		console.error(`[mcp] ${tool.name} threw`, error)
		return { error: `${tool.name} failed unexpectedly. Try again; if it keeps failing, report the time of the call.` }
	}
}

/** A fresh server per request: a handful of Map writes, and the server holds no state. */
export function buildMcpServer(ctx: McpContext): McpServer {
	const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION }, { instructions: MCP_SERVER_INSTRUCTIONS })
	for (const tool of MCP_TOOLS) {
		server.registerTool(
			tool.name,
			{
				description: tool.description,
				// Strict: an unknown argument is an error the model can read, not a silent no-op.
				inputSchema: z.object(tool.inputSchema).strict(),
				annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, openWorldHint: false },
			},
			async args => toContent(await runTool(tool, args, ctx)),
		)
	}
	return server
}
