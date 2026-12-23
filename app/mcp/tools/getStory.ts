import { keyDisplayName } from '~/utils/agent-presence'
import { displayName } from '~/utils/person-name'
import { loadProjectedDates, projectedDay } from '~/utils/projected-dates.server'
import { eventGitHubLogin, type NamedEvent } from '~/utils/story-events.server'
import { forAgents, MOVE_FOLD_MS, moveText } from '~/utils/story-moves'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { clip, projectIdArg, requireProjectAccess, serializeStory, storyIdArg, type StoryProject } from '../access'
import { defineTool, type McpContext } from '../types'

const HISTORY_LIMIT = 20
const MOVES_LIMIT = 5
// Descriptions are stored whole; an agent rarely needs more than the start of each version
const HISTORY_VALUE_MAX = 500

/** person is what the board calls whoever did it, or whose key did; actor is as it was before people could choose a name. */
function actorOf(event: NamedEvent) {
	const actor = keyDisplayName(event.actorLabel)
	if (event.actorKeyId !== null) {
		return { actor, actorType: 'apiKey', person: event.person ? displayName(event.person) : null }
	}
	if (event.actorUserId !== null) return { actor, actorType: 'person', person: event.person?.name ?? actor }
	const login = eventGitHubLogin(event)
	return login === null
		? { actor: event.actorLabel, actorType: 'import', person: null }
		: { actor: login, actorType: 'github', person: null }
}

export function serializeHistory(events: NamedEvent[]) {
	return events.map(event => {
		const { oldValue, newValue } = event.field === 'position' ? moveText(event, forAgents) : event
		return {
			at: event.createdAt.toISOString(),
			...actorOf(event),
			field: event.field,
			oldValue: clip(oldValue, HISTORY_VALUE_MAX),
			newValue: clip(newValue, HISTORY_VALUE_MAX),
		}
	})
}

/** One story with its comments and newest history, for get_story and the REST API; the caller has checked access. */
export async function fullStory(ctx: McpContext, project: StoryProject, storyId: string) {
	const db = createTrackerDb(ctx.prisma, project.id)
	const [story, history] = await Promise.all([
		db.getStoryById(storyId),
		db.getNewestHistory(storyId, { changes: HISTORY_LIMIT, moves: MOVES_LIMIT }),
	])
	if (!story) return null
	const dates = story.type === 'release' ? await loadProjectedDates(ctx.prisma, project.id) : null
	return {
		...serializeStory(ctx, project, story, true),
		projectedDate: projectedDay(dates?.get(story.id)),
		history: serializeHistory(history),
	}
}

export const getStory = defineTool({
	name: 'get_story',
	description: `One story in full: fields (pivotalId is its old Pivotal Tracker id, or null), label names, every comment oldest first (author, authorName, the name they chose, and agent, the API key that wrote it for them or null), and history: the newest ${HISTORY_LIMIT} changes plus the newest ${MOVES_LIMIT} moves up or down its list (field position), together newest first, each with at, actor (API key name, person, GitHub login, or "import"), actorType (apiKey, person, github or import), person (who did it by the name they chose, for apiKey whose key it was; null for github, import, a revoked key and an agent's changes from before a JSON import), field (created, title, description, type, points, priority, deadline, blockedReason, proofUrl, state, label, project, owner, requester, imported, position, blocker) and oldValue/newValue as text (null for none; a label, owner or blocker change has the name, email or TR-number on one side; a position change says where the story stood, "below #12 Fix login", and where it went in the same list, "up, above #5 Add tax", and one actor's moves within ${MOVE_FOLD_MS / 60_000} minutes are one change; long values are cut at ${HISTORY_VALUE_MAX} characters). A rejected story carries rejectionReason, the newest "Rejected: " comment without the prefix (null when the reviewer gave none). blocked says whether anything blocks it now: blockedReason, a typed note someone must clear, or a story in blockedBy (id, number, title, state) that is not accepted yet; an accepted one no longer blocks, and blocks again if it leaves accepted. A release in the current iteration or backlog has projectedDate, as in list_stories.`,
	inputSchema: { projectId: projectIdArg, storyId: storyIdArg },
	readOnly: true,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'read')
		if (!access.ok) return { error: access.error }
		const story = await fullStory(ctx, access.project, args.storyId)
		return story ? { ok: story } : { error: `Story ${args.storyId} not found in project ${args.projectId}.` }
	},
})
