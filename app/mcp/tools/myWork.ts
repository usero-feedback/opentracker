import { isMemberRole } from '~/utils/board-access'
import { myWorkOrder } from '~/utils/overview.server'
import { getListStories } from '~/utils/tracker-db.server'
import { serializeStory } from '../access'
import { defineTool } from '../types'
import { LIST_STORIES_DEFAULT_LIMIT, LIST_STORIES_MAX_LIMIT, PAGE_ARGS, rejectionComments } from './listStories'

export const myWork = defineTool({
	name: 'my_work',
	description: `Your unfinished stories across every project you are an owner or member of, without comments: the ones this API key's user owns, grouped by project (newest project first) and, in each, rejected first, then started, finished, delivered and unstarted, in board order. Each story carries its project's id and name. Accepted and icebox stories are left out. Pages of ${LIST_STORIES_DEFAULT_LIMIT} (max ${LIST_STORIES_MAX_LIMIT}); when hasMore is true call again with offset = nextOffset.`,
	inputSchema: PAGE_ARGS,
	readOnly: true,
	handler: async ({ limit, offset }, ctx) => {
		const memberships = await ctx.prisma.projectMember.findMany({
			where: { userId: ctx.user.id },
			select: { role: true, project: { select: { id: true, name: true, estimateBugsAndChores: true } } },
			orderBy: { project: { createdAt: 'desc' } },
		})
		const projects = memberships.flatMap(m => (isMemberRole(m.role) ? [{ ...m.project, role: m.role }] : []))
		const work = await myWorkOrder(ctx.prisma, ctx.user.id, projects)
		const all = work.flatMap(({ project, groups }) =>
			groups.flatMap(g => g.stories.map(({ id, state }) => ({ project, id, state }))),
		)
		// Only this page's stories are loaded whole
		const page = all.slice(offset, offset + limit)
		const [stories, comments] = await Promise.all([
			getListStories(
				ctx.prisma,
				page.map(p => p.id),
			),
			rejectionComments(ctx.prisma, page),
		])
		const nextOffset = offset + page.length
		const hasMore = nextOffset < all.length
		return {
			ok: {
				stories: page.flatMap(({ project, id }) => {
					const story = stories.get(id)
					if (!story) return []
					const json = serializeStory(ctx, project, { ...story, comments: comments.get(id) ?? [] }, false)
					return [{ project: { id: project.id, name: project.name }, ...json }]
				}),
				totalCount: all.length,
				returned: page.length,
				offset,
				hasMore,
				nextOffset: hasMore ? nextOffset : null,
			},
		}
	},
})
