import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { idInSearch } from '~/utils/pivotal-id'
import { storyIdsFor } from '~/utils/pivotal-id.server'
import { loadProjectedDates, projectedDay } from '~/utils/projected-dates.server'
import { REJECTION_PREFIX } from '~/utils/rejection'
import { SEARCH_MAX } from '~/utils/search-query'
import { columnOfState, SETTLED_STATES, WORK_IN_PROGRESS_STATES } from '~/utils/story-position'
import { isTooMuch, searchStories, TOO_MUCH, whereStoryHas, type Found } from '~/utils/story-search.server'
import { getListStories, listStoriesWithBlockers, type Comment, type Story } from '~/utils/tracker-db.server'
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
// Whole stories, for a word nobody typed: enough to see whether it was the one meant
export const NEAR_LIMIT = 10

export const STORY_FILTERS = {
	state: storyStateArg.optional().describe('Only stories in this state.'),
	type: storyTypeArg.optional().describe('Only stories of this type.'),
	label: z.string().trim().min(1).optional().describe('Only stories carrying this label name (exact).'),
	query: z
		.string()
		.trim()
		.min(1)
		.max(SEARCH_MAX)
		.optional()
		.describe(
			'A search in Pivotal Tracker syntax, the same as the board\'s search box: label:billing state:started,finished -type:chore "exact phrase". See the tool description. The other filters narrow it further.',
		),
	search: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe(
			'Case-insensitive substring match on title or description; query looks in comments too, so use that for a name from a commit. An id, "187000109", "#12" or "TR-12", also finds the story with that number, then any with that Pivotal Tracker id: they come first, accepted, closed or neither.',
		),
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
	for (const c of rows) {
		byStory.set(c.storyId, [...(byStory.get(c.storyId) ?? []), { ...c, author: null, authorEmail: null, agent: null }])
	}
	return byStory
}

/** One page of a project's stories, for list_stories and the REST API; the caller has checked access. */
export async function storyPage(ctx: McpContext, project: StoryProject, args: StoryPageArgs): Promise<McpToolResult> {
	// `contains` is LIKE on SQLite: case-insensitive for ASCII already.
	const where: Prisma.StoryWhereInput = { projectId: project.id }
	if (args.type) where.type = args.type
	if (args.label) where.labels = { some: { label: { name: args.label } } }
	if (args.owner) {
		const owner = await resolveMemberArg(ctx, project.id, args.owner)
		if (!owner.ok) return { error: owner.error }
		where.owners = { some: { userId: owner.member.userId } }
	}
	if (args.query) return queryPage(ctx, project, args, args.query, where)

	// Stories an id names lead the list, accepted ones too: old commits mostly cite finished work
	const id = args.search ? idInSearch(args.search) : null
	const ids = id === null ? [] : await storyIdsFor(ctx.prisma, project.id, id)
	const named =
		ids.length === 0
			? []
			: await ctx.prisma.story.findMany({
					where: { AND: [where, { state: args.state, id: { in: ids } }] },
				})
	named.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
	const namedPage = named.slice(args.offset, args.offset + args.limit)

	where.state = args.state ?? { notIn: [...SETTLED_STATES] }
	if (args.search) where.OR = await whereStoryHas(ctx.prisma, project.id, args.search)
	if (isTooMuch(where)) return { error: TOO_MUCH }
	if (named.length > 0) where.id = { notIn: named.map(s => s.id) }
	const offset = Math.max(0, args.offset - named.length)
	const limit = args.limit - namedPage.length

	// Board order, paged across segments: work in progress, then the rest of Current, then the icebox, each by position
	const segments: Prisma.StoryWhereInput[] = [
		{ AND: [where, { state: { in: [...WORK_IN_PROGRESS_STATES] } }] },
		{ AND: [where, { state: { notIn: [...WORK_IN_PROGRESS_STATES, 'unscheduled'] } }] },
		{ AND: [where, { state: 'unscheduled' }] },
	]
	const counts = await Promise.all(segments.map(segment => ctx.prisma.story.count({ where: segment })))
	const totalCount = counts.reduce((sum, count) => sum + count, named.length)
	let skipBefore = 0
	const pages = segments.map((segment, i) => {
		const skip = Math.max(0, offset - skipBefore)
		const takenBefore = Math.max(0, Math.min(skipBefore - offset, limit))
		const take = Math.min(limit - takenBefore, counts[i] - skip)
		skipBefore += counts[i]
		return take <= 0
			? Promise.resolve([])
			: ctx.prisma.story.findMany({
					where: segment,
					orderBy: [{ position: 'asc' }, { number: 'asc' }],
					skip,
					take,
				})
	})
	const rows = [...namedPage, ...(await Promise.all(pages)).flat()]

	return { ok: await pageJson(ctx, project, await listStoriesWithBlockers(ctx.prisma, rows), args.offset, totalCount) }
}

/** A page of what the board's search finds, narrowed by the other filters. */
async function queryPage(
	ctx: McpContext,
	project: StoryProject,
	{ search, state, limit, offset, type, label, owner }: StoryPageArgs,
	query: string,
	filter: Prisma.StoryWhereInput,
): Promise<McpToolResult> {
	const id = search ? idInSearch(search) : null
	const named = id === null ? [] : await storyIdsFor(ctx.prisma, project.id, id)
	const text = search ? { OR: [...(await whereStoryHas(ctx.prisma, project.id, search)), { id: { in: named } }] } : {}
	const isFiltered = [type, label, owner, search].some(arg => arg !== undefined)
	const found = await searchStories(
		ctx.prisma,
		project.id,
		query,
		// Only people on the project get here, and all of them see names
		{ access: 'viewer', userId: ctx.user.id },
		{ filter: isFiltered ? { AND: [filter, text] } : undefined, state, limit, offset, nearLimit: Math.min(limit, NEAR_LIMIT) },
	)
	if (!found.ok) return { error: found.error }
	const [page, near] = await Promise.all([
		foundJson(ctx, project, found, offset),
		found.near ? foundJson(ctx, project, found.near, 0) : null,
	])
	if (!found.near || !near) return { ok: { ...page, near: null } }
	const { stories, totalCount, acceptedNotShown, closedNotShown } = near
	const { query: searched, replaced } = found.near
	// No paging of its own: the rest come from a search for its query
	return { ok: { ...page, near: { query: searched, replaced, stories, totalCount, acceptedNotShown, closedNotShown } } }
}

async function foundJson(ctx: McpContext, project: StoryProject, { rows, total, acceptedToo, closedToo }: Found, offset: number) {
	const byId = await getListStories(
		ctx.prisma,
		rows.map(r => r.id),
	)
	const stories = rows.flatMap(r => byId.get(r.id) ?? [])
	const page = await pageJson(ctx, project, stories, offset, total)
	return { ...page, acceptedNotShown: acceptedToo, closedNotShown: closedToo }
}

async function pageJson(ctx: McpContext, project: StoryProject, rows: Story[], offset: number, totalCount: number) {
	const commentsByStory = await rejectionComments(ctx.prisma, rows)

	// The plan needs the whole backlog, so only read it for a page with a planned release
	const hasRelease = rows.some(r => r.type === 'release' && columnOfState(r.state) === 'current')
	const dates = hasRelease ? await loadProjectedDates(ctx.prisma, project.id) : new Map<string, Date>()

	const nextOffset = offset + rows.length
	const hasMore = nextOffset < totalCount
	return {
		stories: rows.map(s => ({
			...serializeStory(ctx, project, { ...s, comments: commentsByStory.get(s.id) ?? [] }, false),
			projectedDate: s.type === 'release' ? projectedDay(dates.get(s.id)) : null,
		})),
		totalCount,
		returned: rows.length,
		offset,
		hasMore,
		nextOffset: hasMore ? nextOffset : null,
	}
}

export const listStories = defineTool({
	name: 'list_stories',
	description: `List stories in a project in board order, without comments: the current iteration and backlog top to bottom (work in progress first, then unstarted), then the icebox top to bottom. A query with words in it puts the best match first instead (below). Filter by state, type, label name, text or owner ("me" lists your own work); accepted stories, and closed ones (not being done), are excluded unless you ask for state "accepted" or "closed" or search for one by id.

query takes a whole search in Pivotal Tracker syntax, the same one the board's search box takes. Words and "quoted phrases" look in titles, descriptions, comments and label names, and every term must match. Comments include the ones GitHub commits and pull requests leave (their first line), so a code name such as round_tax or app/tax.ts finds the stories whose commits mention it. Keywords: name: (title only), label:, epic:, state: and type: (both take a list, state:started,finished), owner:, requester: (a name, initials or email, or me), mywork:me (their unfinished stories), id:12,187000109, is:blocked (a note, or a story it waits for that is not accepted or closed), has: and no: with label, epic, owner, requester, blocker or comment. - in front excludes (-label:later), OR and parentheses combine: (label:design OR label:ux) state:unstarted. Quote values with spaces: label:"needs design". With words in the query, the open stories that have them all in the title come first, then those that need a label name too, then the description, then comments; ties, and queries of keywords only, are in board order. A query that is just a number (12, #12, TR-12) puts that story first. includedone:true or state:accepted includes accepted stories, which come after every open one, ranked the same way with the newest first in a tie (only newest first when over 1,000 match); otherwise acceptedNotShown counts the accepted ones that match too. state:closed finds closed stories, after all others; includedone:true does not, and closedNotShown counts those that match: look there before you file something that may have been turned down. label: and epic: match the start of any word in the name, unlike the label filter, which is exact. An unknown keyword is searched as plain text.

stories only ever holds exact matches. When there are none, near may hold what a close word finds: near.replaced says which words were swapped (typed "bloker", searched "blocker"), near.query is the search that was run, near.stories its first ${NEAR_LIMIT} at most and near.totalCount how many there are. Those stories do not contain what you asked for, so check that the swapped word is the one you meant; for more of them pass near.query as query. A word is only swapped when no story in the project has it, whatever its state and your other filters. So near is null when there were matches, when nothing was close, and when stories your filters or a state left out have the words: with the state filter acceptedNotShown and closedNotShown are 0, so before you call something new, search again without filters. Never swapped: quoted phrases, excluded words, keywords, words in an OR, numbers and code names such as round_tax.

A story imported from Pivotal Tracker has its old id as pivotalId, so an id cited in an old commit or PR finds it: pass it as search. Pages of ${LIST_STORIES_DEFAULT_LIMIT} (max ${LIST_STORIES_MAX_LIMIT}); when hasMore is true call again with offset = nextOffset. A release in the current iteration or backlog has projectedDate (YYYY-MM-DD), the last day of the iteration it lands in at the current velocity; compare it with deadline. It is null on everything else. blocked is true while a story has a blockedReason (a typed note) or waits for a story in blockedBy that is not accepted or closed yet: leave blocked stories alone. Use get_story for one story with its comments.`,
	inputSchema: { projectId: projectIdArg, ...STORY_FILTERS, ...PAGE_ARGS },
	readOnly: true,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'read')
		return access.ok ? storyPage(ctx, access.project, args) : { error: access.error }
	},
})
