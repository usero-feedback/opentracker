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
export const MCP_SERVER_VERSION = '1.14.0'

/** Sent in the initialize result; Claude Code shows the model only tool names until it loads one, so this routes the workflow. */
export const MCP_SERVER_INSTRUCTIONS = `Tracker is a lightweight story board (icebox, backlog, current iteration, done). Auth is an API key from https://tracker.usero.io/profile sent as "Authorization: Bearer lt_...". If a call returns 401, ask the user for a key; there is no signup flow here.

Workflow: list_projects for the projectId and your role on it (owner, member or viewer; a viewer can read but every write is refused), then list_stories (filter by state, type, label, search, or owner "me" for your own work) to read the board in board order (current iteration, backlog, then icebox, so the first unstarted story is the top of the queue) and get_story for one story with its comments and its recent history (who changed which field, from what to what). my_work lists your unfinished stories across every project at once, rejected first in each. When you begin work on a story call update_story with state "started" (the card then shows your API key's name and how long ago, and a story with no owners becomes yours; owners takes member emails or "me" to set them yourself); when the work is done, state "finished" with proofUrl set to the PR or preview URL so the reviewer can open it from the card (delivered/accepted/rejected are the review steps a human usually takes). A rejected story carries rejectionReason, the reviewer's note on what to change. create_story files a new story into the icebox, or straight into the current iteration in any state when you pass state; add_comment leaves progress notes or PR links on a story; list_labels gives the exact label names update_story and create_story accept, and create_label adds a missing one. To work the board in a loop, call next_story (it takes rejected stories first, then the top unstarted one, skips stories someone else owns, and starts the one it picks so parallel agents never get the same story), do the work, update_story state "finished" with proofUrl, and repeat until it returns story: null. reorder_story changes a story's place on its own board (before or after another story, or the top or bottom of the backlog or icebox); move_story moves a story with its comments and labels to another project you can edit.

Epics: an epic is a label with a priority and a progress bar; every story with that label is in it. list_epics gives them highest priority first with accepted, in progress and unstarted stories and points; list_stories with label = the epic name lists its open stories; create_epic makes one (and its label if missing); update_epic renames it (the label too), describes it or moves it. Put a story in an epic by giving it the label.

Dates: to answer "when will it ship", read projectedDate on a release (list_stories type "release", or get_story) or on an epic (list_epics). It comes from the order of the backlog and the current velocity, so it moves when either does. For "will it make the deadline, and what should move?" call get_plan: the current and coming iterations with their dates, points against capacity and stories, every open release with how many days late it is, and the unestimated stories that make those dates less sure. A release waits for every story above it, so to pull in a late one move what it doesn't need below it (reorder_story with afterStoryId = the release's id) or into the icebox (to "icebox_top"), not move_story, which sends a story to another project; and give unestimated stories points with update_story; update_story deadline moves the deadline itself. Then call get_plan again and report the new dates. The order and the deadlines are the team's plan: suggest the change first unless you were asked to make it.

Projects: create_project makes a new board you own (private unless isPublic); update_project (owners only) renames one or makes it public (anyone with the URL can view it read-only, only its owners and members can change it) or private again. Inviting people happens on the board's Members page; iteration length, point scale and velocity on its Settings page.

Points: each project has its own scale. list_projects returns pointValues; only pass one of those, and only give a bug or chore points when estimateBugsAndChores is true.

Story ids are the "id" field, not the number. Never invent counts or states; read first, then write.`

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
