import type { ActionFunctionArgs, LoaderFunctionArgs } from 'react-router'
import { data } from 'react-router'
import { z } from 'zod'
import { pointsArg, storyTypeArg } from '~/mcp/access'
import { LIST_STORIES_DEFAULT_LIMIT, LIST_STORIES_MAX_LIMIT, STORY_FILTERS, storyPage } from '~/mcp/tools/listStories'
import { requireApiUser } from '~/utils/api-auth.server'
import { apiProjectRead, queryOf } from '~/utils/api-read.server'
import { canEdit, isMemberRole } from '~/utils/board-access'
import { getPrisma } from '~/utils/db.server'
import { checkPoints } from '~/utils/project-settings.server'
import { requireApiSearchLimit } from '~/utils/rateLimit.server'
import { keyActor } from '~/utils/story-events.server'
import { createTrackerDb } from '~/utils/tracker-db.server'

// Request schema
const CreateStorySchema = z.object({
	title: z.string().min(1, 'Title is required'),
	description: z.string().optional(),
	type: storyTypeArg.optional(),
	labels: z.array(z.string()).optional(),
	points: pointsArg.optional(),
})

// Response schema
interface CreateStoryResponse {
	id: string
	number: number
	url: string
	title: string
}

// list_stories' filters and paging, as query parameters
const ListStoriesQuery = z.strictObject({
	...STORY_FILTERS,
	limit: z.coerce.number().int().min(1).max(LIST_STORIES_MAX_LIMIT).default(LIST_STORIES_DEFAULT_LIMIT),
	offset: z.coerce.number().int().min(0).default(0),
})

export const loader = (args: LoaderFunctionArgs) =>
	apiProjectRead(args, 400, async (ctx, { project }) => {
		const query = ListStoriesQuery.parse(queryOf(args.request))
		if (query.query !== undefined || query.search !== undefined) requireApiSearchLimit(ctx.user.id)
		return storyPage(ctx, project, query)
	})

export async function action({ params, request, context }: ActionFunctionArgs) {
	// Only allow POST requests
	if (request.method !== 'POST') {
		return data({ error: 'Method not allowed' }, { status: 405 })
	}

	try {
		// Authenticate using API key
		const apiUser = await requireApiUser(request, context)

		// Get and validate projectId
		const { projectId } = params
		if (!projectId) {
			return data({ error: 'Project ID is required' }, { status: 400 })
		}

		const prisma = getPrisma({ context })

		// Missing and not-a-member both 404, so project ids cannot be probed
		const member = await prisma.projectMember.findUnique({
			where: { projectId_userId: { projectId, userId: apiUser.id } },
			select: { role: true },
		})
		if (!member || !isMemberRole(member.role)) {
			return data({ error: 'Project not found' }, { status: 404 })
		}
		if (!canEdit(member.role)) {
			return data({ error: 'You are a viewer on this project, so you can read it but not change it.' }, { status: 403 })
		}

		// Parse request body
		const body = await request.json()
		const parsed = CreateStorySchema.parse(body)
		const pointsError = await checkPoints(prisma, projectId, parsed.points, parsed.type ?? 'feature')
		if (pointsError) return data({ error: pointsError }, { status: 400 })

		// Resolve label IDs from label names
		const labelIds: string[] = []
		if (parsed.labels && parsed.labels.length > 0) {
			const labels = await prisma.label.findMany({
				where: {
					projectId,
					name: { in: parsed.labels },
				},
				select: { id: true, name: true },
			})

			// Map label names to IDs
			labelIds.push(...labels.map(l => l.id))

			// Warn if some labels weren't found (optional, could also create them)
			if (labels.length !== parsed.labels.length) {
				const foundNames = new Set(labels.map(l => l.name))
				const missingLabels = parsed.labels.filter(name => !foundNames.has(name))
				console.warn(`Labels not found: ${missingLabels.join(', ')}`)
			}
		}

		// Create story using tracker DB
		const trackerDb = createTrackerDb(prisma, projectId, { actor: keyActor(apiUser, apiUser.apiKey) })
		const story = await trackerDb.createStory({
			title: parsed.title,
			description: parsed.description ?? '',
			type: parsed.type ?? 'feature',
			state: 'unscheduled', // API-created stories go to icebox
			points: parsed.points ?? null,
			priority: false,
			iteration: null, // Icebox
			labels: labelIds.map(id => ({ id, name: '', color: '' })), // Just need IDs for creation
			deadline: null,
		})

		// The origin the caller used, like the MCP server's story links
		const dashboardUrl = new URL(request.url).origin

		// Build response
		const response: CreateStoryResponse = {
			id: story.id,
			number: story.number,
			url: `${dashboardUrl}/tracker/${projectId}?story=${story.number}`,
			title: story.title,
		}

		return data(response, {
			status: 201,
			headers: {
				'Content-Type': 'application/json',
			},
		})
	} catch (error) {
		// 401/429 from the auth helper are already the intended response.
		if (error instanceof Response) throw error
		// Handle Zod validation errors
		if (error instanceof z.ZodError) {
			return data(
				{
					error: 'Validation error',
					details: error.issues,
				},
				{ status: 400 },
			)
		}

		// Handle other errors
		console.error('Error creating story:', error)
		return data(
			{
				error: error instanceof Error ? error.message : 'Internal server error',
			},
			{ status: 500 },
		)
	}
}
