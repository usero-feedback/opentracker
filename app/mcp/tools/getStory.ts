import { keyDisplayName } from '~/utils/agent-presence'
import type { StoredEvent } from '~/utils/story-events.server'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { projectIdArg, requireProjectAccess, serializeStory, storyIdArg } from '../access'
import { defineTool } from '../types'

const HISTORY_LIMIT = 20
// Descriptions are stored whole; an agent rarely needs more than the start of each version
const HISTORY_VALUE_MAX = 500

function clip(value: string | null): string | null {
	return value !== null && value.length > HISTORY_VALUE_MAX ? `${value.slice(0, HISTORY_VALUE_MAX)}…` : value
}

export function serializeHistory(events: StoredEvent[]) {
	return events.map(event => ({
		at: event.createdAt.toISOString(),
		actor: event.actorUserId === null && event.actorKeyId === null ? event.actorLabel : keyDisplayName(event.actorLabel),
		actorType: event.actorKeyId !== null ? 'apiKey' : event.actorUserId !== null ? 'person' : 'import',
		field: event.field,
		oldValue: clip(event.oldValue),
		newValue: clip(event.newValue),
	}))
}

export const getStory = defineTool({
	name: 'get_story',
	description: `One story in full: fields, label names, every comment oldest first, and history: the newest ${HISTORY_LIMIT} changes, newest first, each with at, actor (API key name, person, or "import"), actorType, field (created, title, description, type, points, priority, deadline, blockedReason, proofUrl, state, label, project, owner, requester, imported) and oldValue/newValue as text (null for none; a label or owner change has the name or email on one side; long values are cut at ${HISTORY_VALUE_MAX} characters). A rejected story carries rejectionReason, the newest "Rejected: " comment without the prefix (null when the reviewer gave none).`,
	inputSchema: { projectId: projectIdArg, storyId: storyIdArg },
	readOnly: true,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'read')
		if (!access.ok) return { error: access.error }
		const db = createTrackerDb(ctx.prisma, args.projectId)
		const [story, history] = await Promise.all([db.getStoryById(args.storyId), db.getStoryHistory(args.storyId, HISTORY_LIMIT)])
		if (!story) return { error: `Story ${args.storyId} not found in project ${args.projectId}.` }
		return { ok: { ...serializeStory(ctx, access.project, story, true), history: serializeHistory(history) } }
	},
})
