import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { keyDisplayName } from '~/utils/agent-presence'
import { displayName } from '~/utils/board-access'
import { storyOwner } from '~/utils/owners'
import { OWNERS_INCLUDE } from '~/utils/owners.server'
import { loadProjectedDates, projectedDay } from '~/utils/projected-dates.server'
import { REJECTION_PREFIX } from '~/utils/rejection'
import { WORK_IN_PROGRESS_STATES } from '~/utils/story-position'
import type { Comment, StoryState, StoryType } from '~/utils/tracker-db.server'
import {
	projectIdArg,
	requireProjectAccess,
	resolveMemberArg,
	serializeStory,
	storyStateArg,
	storyTypeArg,
	type StoryProject,
} from '../access'
import { defineTool, type McpContext, type McpToolResult } from '../types'

export const LIST_STORIES_DEFAULT_LIMIT = 50
export const LIST_STORIES_MAX_LIMIT = 200

export const STORY_FILTERS = {
	state: storyStateArg.optional().describe('Only stories in this state.'),
	type: storyTypeArg.optional().describe('Only stories of this type.'),
	label: z.string().trim().min(1).optional().describe('Only stories carrying this label name (exact).'),
	search: z.string().trim().min(1).max(200).optional().describe('Case-insensitive substring match on title or description.'),
	owner: z
		.string()
		.trim()
		.min(1)
		.max(320)
		.optional()
		.describe('Only stories this person owns: "me" for this API key\'s user, or a member\'s email.'),
}

export const PAGE_ARGS = {
	limit: z.number().int().min(1).max(LIST_STORIES_MAX_LIMIT).default(LIST_STORIES_DEFAULT_LIMIT),
	offset: z.number().int().min(0).default(0).describe('Stories to skip; pass nextOffset from the previous page.'),
}

type StoryPageArgs = z.infer<z.ZodObject<typeof STORY_FILTERS & typeof PAGE_ARGS>>

/** The "Rejected: " comments of the rejected stories here, in one query, so rejectionReason is real without loading all comments. */
export async function rejectionComments(
	prisma: PrismaClient,
	stories: ReadonlyArray<{ id: string; state: string }>,
): Promise<Map<string, Comment[]>> {
	const ids = stories.filter(s => s.state === 'rejected').map(s => s.id)
	const rows =
		ids.length === 0
			? []
			: await prisma.comment.findMany({
					where: { storyId: { in: ids }, content: { startsWith: REJECTION_PREFIX } },
					select: { id: true, storyId: true, content: true, createdAt: true },
				})
	const byStory = new Map<string, Comment[]>()
	for (const c of rows) byStory.set(c.storyId, [...(byStory.get(c.storyId) ?? []), { ...c, author: null }])
	return byStory
}

/** One page of a project's stories, for list_stories and the REST API; the caller has checked access. */
export async function storyPage(ctx: McpContext, project: StoryProject, args: StoryPageArgs): Promise<McpToolResult> {
	// `contains` is LIKE on SQLite: case-insensitive for ASCII already.
	const where: Prisma.StoryWhereInput = { projectId: project.id }
	where.state = args.state ?? { not: 'accepted' }
	if (args.type) where.type = args.type
	if (args.label) where.labels = { some: { label: { name: args.label } } }
	if (args.search) where.OR = [{ title: { contains: args.search } }, { description: { contains: args.search } }]
	if (args.owner) {
		const owner = await resolveMemberArg(ctx, project.id, args.owner)
		if (!owner.ok) return { error: owner.error }
		where.owners = { some: { userId: owner.member.userId } }
	}

	// Board order, paged across segments: work in progress, then the rest of Current, then the icebox, each by position
	const segments: Prisma.StoryWhereInput[] = [
		{ AND: [where, { state: { in: [...WORK_IN_PROGRESS_STATES] } }] },
		{ AND: [where, { state: { notIn: [...WORK_IN_PROGRESS_STATES, 'unscheduled'] } }] },
		{ AND: [where, { state: 'unscheduled' }] },
	]
	const counts = await Promise.all(segments.map(segment => ctx.prisma.story.count({ where: segment })))
	const totalCount = counts.reduce((sum, count) => sum + count, 0)
	let skipBefore = 0
	const pages = segments.map((segment, i) => {
		const skip = Math.max(0, args.offset - skipBefore)
		const takenBefore = Math.max(0, Math.min(skipBefore - args.offset, args.limit))
		const take = Math.min(args.limit - takenBefore, counts[i] - skip)
		skipBefore += counts[i]
		return take <= 0
			? Promise.resolve([])
			: ctx.prisma.story.findMany({
					where: segment,
					include: {
						labels: { include: { label: true } },
						startedByKey: { select: { name: true } },
						requestedBy: { select: { email: true } },
						owners: OWNERS_INCLUDE,
						_count: { select: { comments: true } },
					},
					orderBy: [{ position: 'asc' }, { number: 'asc' }],
					skip,
					take,
				})
	})
	const rows = (await Promise.all(pages)).flat()

	const commentsByStory = await rejectionComments(ctx.prisma, rows)

	// The plan needs the whole backlog, so only read it for a page with a planned release
	const hasRelease = rows.some(r => r.type === 'release' && r.state !== 'unscheduled' && r.state !== 'accepted')
	const dates = hasRelease ? await loadProjectedDates(ctx.prisma, project.id) : new Map<string, Date>()

	const nextOffset = args.offset + rows.length
	const hasMore = nextOffset < totalCount
	return {
		ok: {
			stories: rows.map(r => ({
				...serializeStory(
					ctx,
					project,
					{
						...r,
						type: r.type as StoryType,
						state: r.state as StoryState,
						labels: r.labels.map(sl => sl.label),
						commentCount: r._count.comments,
						startedBy: r.startedByKey ? keyDisplayName(r.startedByKey.name) : null,
						requestedBy: r.requestedBy ? displayName(r.requestedBy.email) : null,
						owners: r.owners.map(o => storyOwner(o.user)),
						comments: commentsByStory.get(r.id) ?? [],
					},
					false,
				),
				projectedDate: r.type === 'release' ? projectedDay(dates.get(r.id)) : null,
			})),
			totalCount,
			returned: rows.length,
			offset: args.offset,
			hasMore,
			nextOffset: hasMore ? nextOffset : null,
		},
	}
}

export const listStories = defineTool({
	name: 'list_stories',
	description: `List stories in a project in board order, without comments: the current iteration and backlog top to bottom (work in progress first, then unstarted), then the icebox top to bottom. Filter by state, type, label name, text or owner ("me" lists your own work); accepted stories are excluded unless you ask for state "accepted". Pages of ${LIST_STORIES_DEFAULT_LIMIT} (max ${LIST_STORIES_MAX_LIMIT}); when hasMore is true call again with offset = nextOffset. A release in the current iteration or backlog has projectedDate (YYYY-MM-DD), the last day of the iteration it lands in at the current velocity; compare it with deadline. It is null on everything else. Use get_story for one story with its comments.`,
	inputSchema: { projectId: projectIdArg, ...STORY_FILTERS, ...PAGE_ARGS },
	readOnly: true,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'read')
		return access.ok ? storyPage(ctx, access.project, args) : { error: access.error }
	},
})
