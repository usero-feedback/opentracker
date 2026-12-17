// Tracker database client with Prisma data access layer
// Multi-tenant aware - all operations scoped by projectId

import type { Prisma, PrismaClient } from '@prisma/client'
import { keyDisplayName } from './agent-presence'
import { iterationNumberAt } from './iterations'
import { defaultLabelColor, findLabelByName, normaliseLabelName } from './label-colors'
import { CURRENT_COLUMN_STATES, endPosition, isCurrentColumnState, transitionPosition } from './story-position'
import { createWithRetry, reserveStoryNumber } from './story-number'
import { parseTasks, setTaskDone } from './tasks'
import { projectChanged } from '~/live/notify.server'

export type TaskToggleResult = { status: 'ok'; description: string } | { status: 'conflict' } | { status: 'notFound' }

export type StoryType = 'feature' | 'bug' | 'chore' | 'release'
export type StoryState = 'unscheduled' | 'unstarted' | 'started' | 'finished' | 'delivered' | 'accepted' | 'rejected'

export interface Label {
	id: string
	name: string
	color: string
}

export interface Comment {
	id: string
	content: string
	createdAt: Date
}

export interface Story {
	id: string
	number: number
	title: string
	description: string
	type: StoryType
	state: StoryState
	points: number | null
	labels: Label[]
	comments?: Comment[] // Optional - only loaded when story is expanded (lazy-loaded)
	commentCount: number
	priority: boolean
	iteration: number | null
	position: number
	deadline: string | null // ISO date string, only for release type
	acceptedAt: Date | null
	/** Why the story is blocked; null when it isn't */
	blockedReason: string | null
	startedAt: Date | null
	/** Display name of the API key that started it; null for a person on the board */
	startedBy: string | null
	proofUrl: string | null
	createdAt: Date
	updatedAt: Date
}

// Who started a story and when: stamped on entering started, cleared back in the backlog or icebox
export function startStamp(
	state: StoryState | undefined,
	actorKeyId: string | null,
	now: Date,
): { startedAt: Date | null | undefined; startedByKeyId: string | null | undefined } {
	if (state === 'started') return { startedAt: now, startedByKeyId: actorKeyId }
	if (state === 'unstarted' || state === 'unscheduled') return { startedAt: null, startedByKeyId: null }
	return { startedAt: undefined, startedByKeyId: undefined }
}

// Relation and columns every story read needs for presence and proof
const PRESENCE_INCLUDE = { startedByKey: { select: { name: true } } } as const

interface PresenceRecord {
	startedAt: Date | null
	proofUrl: string | null
	startedByKey: { name: string } | null
}

function presenceFields(record: PresenceRecord): Pick<Story, 'startedAt' | 'startedBy' | 'proofUrl'> {
	return {
		startedAt: record.startedAt,
		startedBy: record.startedByKey ? keyDisplayName(record.startedByKey.name) : null,
		proofUrl: record.proofUrl,
	}
}

export type NewStory = Pick<
	Story,
	'title' | 'description' | 'type' | 'state' | 'points' | 'priority' | 'iteration' | 'deadline' | 'labels'
> & { id?: string }

export type StoryEdits = Partial<
	Pick<Story, 'title' | 'description' | 'type' | 'points' | 'priority' | 'deadline' | 'labels' | 'blockedReason' | 'proofUrl'>
>

// Convert Prisma story record to Story interface
function mapStory(record: {
	id: string
	number: number
	title: string
	description: string
	type: string
	state: string
	points: number | null
	priority: boolean
	iteration: number | null
	position: number
	deadline: string | null
	acceptedAt: Date | null
	blockedReason: string | null
	startedAt: Date | null
	proofUrl: string | null
	startedByKey: { name: string } | null
	createdAt: Date
	updatedAt: Date
	labels: Array<{
		label: {
			id: string
			name: string
			color: string
		}
	}>
	comments: Array<{
		id: string
		content: string
		createdAt: Date
	}>
	_count?: {
		comments: number
	}
}): Story {
	return {
		id: record.id,
		number: record.number,
		title: record.title,
		description: record.description,
		type: record.type as StoryType,
		state: record.state as StoryState,
		points: record.points,
		priority: record.priority,
		iteration: record.iteration,
		position: record.position,
		deadline: record.deadline,
		acceptedAt: record.acceptedAt,
		blockedReason: record.blockedReason,
		labels: record.labels.map(sl => sl.label),
		comments: record.comments.map(c => ({
			id: c.id,
			content: c.content,
			createdAt: c.createdAt,
		})),
		commentCount: record._count?.comments ?? record.comments.length,
		...presenceFields(record),
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
	}
}

// Convert Prisma story record to Story interface WITHOUT loading comments (for list views)
// This is used for lazy-loading optimization - comments are fetched separately when a story is expanded
function mapStoryWithoutComments(record: {
	id: string
	number: number
	title: string
	description: string
	type: string
	state: string
	points: number | null
	priority: boolean
	iteration: number | null
	position: number
	deadline: string | null
	acceptedAt: Date | null
	blockedReason: string | null
	startedAt: Date | null
	proofUrl: string | null
	startedByKey: { name: string } | null
	createdAt: Date
	updatedAt: Date
	labels: Array<{
		label: {
			id: string
			name: string
			color: string
		}
	}>
	_count: {
		comments: number
	}
}): Story {
	return {
		id: record.id,
		number: record.number,
		title: record.title,
		description: record.description,
		type: record.type as StoryType,
		state: record.state as StoryState,
		points: record.points,
		priority: record.priority,
		iteration: record.iteration,
		position: record.position,
		deadline: record.deadline,
		acceptedAt: record.acceptedAt,
		blockedReason: record.blockedReason,
		labels: record.labels.map(sl => sl.label),
		// comments is intentionally omitted - will be lazy-loaded when story is expanded
		commentCount: record._count.comments,
		...presenceFields(record),
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
	}
}

// ============================================================================
// Public API - Multi-tenant tracker database
// ============================================================================

// actorKeyId: the API key making the changes, recorded on any story it starts
export function createTrackerDb(
	prisma: PrismaClient,
	projectId: string,
	{ actorKeyId = null }: { actorKeyId?: string | null } = {},
) {
	// Every write below calls this once it lands, so open boards reload
	const changed = () => projectChanged(prisma, projectId)
	return {
		// Stories - query methods
		async getCurrentStories(): Promise<Story[]> {
			const stories = await prisma.story.findMany({
				where: {
					projectId,
					state: { in: [...CURRENT_COLUMN_STATES] },
				},
				include: {
					labels: {
						include: {
							label: true,
						},
					},
					...PRESENCE_INCLUDE,
					// comments intentionally NOT included - lazy-loaded when story is expanded
					_count: {
						select: { comments: true },
					},
				},
				orderBy: { position: 'asc' },
			})

			return stories.map(mapStoryWithoutComments)
		},

		async getIceboxStories(): Promise<Story[]> {
			const stories = await prisma.story.findMany({
				where: {
					projectId,
					state: 'unscheduled',
				},
				include: {
					labels: {
						include: {
							label: true,
						},
					},
					...PRESENCE_INCLUDE,
					// comments intentionally NOT included - lazy-loaded when story is expanded
					_count: {
						select: { comments: true },
					},
				},
				orderBy: { position: 'asc' },
			})

			return stories.map(mapStoryWithoutComments)
		},

		// All accepted stories, or only those accepted since a date (a null acceptedAt falls back to updatedAt)
		async getDoneStories(since?: Date): Promise<Story[]> {
			const where: Prisma.StoryWhereInput = { projectId, state: 'accepted' }
			if (since) where.OR = [{ acceptedAt: { gte: since } }, { acceptedAt: null, updatedAt: { gte: since } }]
			const stories = await prisma.story.findMany({
				where,
				include: {
					labels: {
						include: {
							label: true,
						},
					},
					...PRESENCE_INCLUDE,
					// comments intentionally NOT included - lazy-loaded when story is expanded
					_count: {
						select: { comments: true },
					},
				},
				orderBy: [{ acceptedAt: 'desc' }, { updatedAt: 'desc' }],
			})

			return stories.map(mapStoryWithoutComments)
		},

		// Just what velocity needs from every accepted story
		async getAcceptedPoints(): Promise<Array<{ points: number | null; acceptedAt: Date }>> {
			const rows = await prisma.story.findMany({
				where: { projectId, state: 'accepted' },
				select: { points: true, acceptedAt: true, updatedAt: true },
			})
			return rows.map(r => ({ points: r.points, acceptedAt: r.acceptedAt ?? r.updatedAt }))
		},

		async getStoryById(id: string): Promise<Story | undefined> {
			// Use findFirst with projectId in where clause to combine lookup and ownership check
			const story = await prisma.story.findFirst({
				where: { id, projectId },
				include: {
					labels: {
						include: {
							label: true,
						},
					},
					comments: {
						orderBy: { createdAt: 'asc' },
					},
					...PRESENCE_INCLUDE,
					_count: {
						select: { comments: true },
					},
				},
			})

			if (!story) {
				return undefined
			}

			return mapStory(story)
		},

		// Lightweight lookup for transition validation
		async getStoryState(id: string): Promise<{ state: StoryState; priority: boolean; iteration: number | null } | undefined> {
			const story = await prisma.story.findFirst({
				where: { id, projectId },
				select: { state: true, priority: true, iteration: true },
			})

			if (!story) {
				return undefined
			}

			return { state: story.state as StoryState, priority: story.priority, iteration: story.iteration }
		},

		/** The iteration in progress today, numbered from 1 at the project's start. */
		async currentIteration(): Promise<number> {
			const project = await prisma.project.findUniqueOrThrow({
				where: { id: projectId },
				select: { createdAt: true, iterationLength: true },
			})
			return iterationNumberAt(project.createdAt, project.iterationLength, new Date())
		},

		// Get comments for a story (lazy-loaded when story is expanded)
		async getStoryComments(storyId: string): Promise<Comment[]> {
			// Verify story belongs to this project
			const story = await prisma.story.findFirst({
				where: { id: storyId, projectId },
				select: { id: true },
			})

			if (!story) {
				return []
			}

			const comments = await prisma.comment.findMany({
				where: { storyId },
				orderBy: { createdAt: 'asc' },
			})

			return comments.map(c => ({
				id: c.id,
				content: c.content,
				createdAt: c.createdAt,
			}))
		},

		// Stories - mutation methods
		// Numbers come from a per-project counter, so deleting the newest story never frees its number
		async createStory(data: NewStory): Promise<Story> {
			const id = data.id ?? crypto.randomUUID()
			const created = await createWithRetry(async () => {
				const [column, number] = await Promise.all([
					prisma.story.findMany({
						where: {
							projectId,
							state: data.state === 'unscheduled' ? 'unscheduled' : { in: [...CURRENT_COLUMN_STATES] },
						},
						select: { position: true, state: true },
					}),
					reserveStoryNumber(prisma, projectId),
				])
				// Work in progress goes where a transition would put it; unstarted and icebox stories join the end
				const position =
					data.state !== 'unstarted' && isCurrentColumnState(data.state)
						? transitionPosition(
								column.map(s => ({ position: s.position, state: s.state as StoryState })),
								data.state,
							)
						: endPosition(column)

				const story = await prisma.story.create({
					data: {
						id,
						number,
						projectId,
						title: data.title,
						description: data.description,
						type: data.type,
						state: data.state,
						points: data.points,
						priority: data.priority,
						iteration: data.iteration,
						position,
						deadline: data.deadline,
						labels: {
							create: data.labels.map(label => ({ label: { connect: { id: label.id } } })),
						},
					},
					include: {
						labels: { include: { label: true } },
						comments: { orderBy: { createdAt: 'asc' } },
						...PRESENCE_INCLUDE,
						_count: { select: { comments: true } },
					},
				})
				return mapStory(story)
			})
			changed()
			return created
		},

		// State, iteration and position go through applyStoryState / reorderStory, never here
		async updateStory(id: string, updates: StoryEdits): Promise<Story | undefined> {
			// Handle label updates separately - labels require special handling
			const { labels, ...otherUpdates } = updates

			// Build update data for non-label fields
			const updateData: Omit<StoryEdits, 'labels'> & { updatedAt: Date } = {
				...otherUpdates,
				updatedAt: new Date(),
			}

			// Use updateMany with projectId in where clause to combine ownership check with update
			// This eliminates the separate ownership verification query
			const result = await prisma.story.updateMany({
				where: { id, projectId },
				data: updateData,
			})

			// If no rows were updated, story doesn't exist or doesn't belong to this project
			if (result.count === 0) {
				return undefined
			}

			// If labels are being updated, handle them separately
			if (labels !== undefined) {
				// Delete all existing labels for this story
				await prisma.storyLabel.deleteMany({
					where: { storyId: id },
				})
				// Create new label associations
				if (labels.length > 0) {
					await prisma.storyLabel.createMany({
						data: labels.map(label => ({
							storyId: id,
							labelId: label.id,
						})),
					})
				}
			}
			changed()

			// Fetch and return the updated story
			return this.getStoryById(id)
		},

		// Compare-and-swap on the stored description, so concurrent ticks and edits never overwrite each other
		async toggleTask(id: string, line: number, done: boolean, text: string): Promise<TaskToggleResult> {
			for (let attempt = 0; attempt < 3; attempt++) {
				const story = await prisma.story.findFirst({ where: { id, projectId }, select: { description: true } })
				if (!story) return { status: 'notFound' }
				const task = parseTasks(story.description).find(t => t.line === line)
				if (!task || task.text !== text) return { status: 'conflict' }
				if (task.done === done) return { status: 'ok', description: story.description }
				const description = setTaskDone(story.description, line, done)
				const result = await prisma.story.updateMany({
					where: { id, projectId, description: story.description },
					data: { description, updatedAt: new Date() },
				})
				if (result.count > 0) {
					changed()
					return { status: 'ok', description }
				}
			}
			return { status: 'conflict' }
		},

		async deleteStory(id: string): Promise<boolean> {
			try {
				// Use deleteMany with projectId in where clause to combine ownership check with delete
				const result = await prisma.story.deleteMany({
					where: { id, projectId },
				})
				if (result.count > 0) changed()
				return result.count > 0
			} catch {
				return false
			}
		},

		// Lightweight update - doesn't fetch story back (for operations where we just need success/fail)
		async updateStoryFields(
			id: string,
			fields: {
				state?: StoryState
				position?: number
				iteration?: number | null
				priority?: boolean
				acceptedAt?: Date | null
			},
		): Promise<boolean> {
			// Leaving accepted clears the acceptance date so velocity stops counting it
			const acceptedAt = fields.state !== undefined && fields.state !== 'accepted' ? null : fields.acceptedAt
			const now = new Date()
			const result = await prisma.story.updateMany({
				where: { id, projectId },
				data: {
					...fields,
					acceptedAt,
					...startStamp(fields.state, actorKeyId, now),
					updatedAt: now,
				},
			})
			if (result.count > 0) changed()
			return result.count > 0
		},

		async positionAfterTransition(id: string, target: StoryState): Promise<number> {
			const column = await prisma.story.findMany({
				where: { projectId, id: { not: id }, state: { in: [...CURRENT_COLUMN_STATES] } },
				select: { position: true, state: true },
			})
			return transitionPosition(
				column.map(s => ({ position: s.position, state: s.state as StoryState })),
				target,
			)
		},

		async endOfColumn(column: 'current' | 'icebox', excludeId: string): Promise<number> {
			const stories = await prisma.story.findMany({
				where: {
					projectId,
					id: { not: excludeId },
					state: column === 'icebox' ? 'unscheduled' : { in: [...CURRENT_COLUMN_STATES] },
				},
				select: { position: true },
			})
			return endPosition(stories)
		},

		// State transitions; use applyStoryState from callers so the iteration stays consistent
		async startStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'started', position: await this.positionAfterTransition(id, 'started') })
		},

		async finishStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'finished', position: await this.positionAfterTransition(id, 'finished') })
		},

		async deliverStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'delivered', position: await this.positionAfterTransition(id, 'delivered') })
		},

		async acceptStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'accepted', acceptedAt: new Date(), iteration: await this.currentIteration() })
		},

		async rejectStory(id: string): Promise<boolean> {
			return this.updateStoryFields(id, { state: 'rejected', position: await this.positionAfterTransition(id, 'rejected') })
		},

		async moveToIcebox(id: string): Promise<boolean> {
			const position = await this.endOfColumn('icebox', id)
			return this.updateStoryFields(id, { state: 'unscheduled', iteration: null, position })
		},

		/** Out of the icebox to the bottom of the backlog, as unstarted. */
		async scheduleStory(id: string): Promise<boolean> {
			const [position, iteration] = await Promise.all([this.endOfColumn('current', id), this.currentIteration()])
			return this.updateStoryFields(id, { state: 'unstarted', iteration, position })
		},

		// Into the icebox resets to unscheduled, as Pivotal does; out of it schedules into the current iteration. Accepted is locked.
		async reorderStory(
			id: string,
			position: number,
			column: 'current' | 'icebox',
		): Promise<{ ok: true } | { error: string; status: number }> {
			const story = await this.getStoryState(id)
			if (!story) return { error: 'Story not found', status: 404 }
			if (story.state === 'accepted') return { error: 'Accepted stories cannot be moved', status: 400 }

			if (column === 'icebox') {
				await this.updateStoryFields(id, { position, iteration: null, state: 'unscheduled' })
			} else if (story.state === 'unscheduled' || story.iteration === null) {
				const iteration = await this.currentIteration()
				await this.updateStoryFields(id, {
					position,
					iteration,
					state: story.state === 'unscheduled' ? 'unstarted' : story.state,
				})
			} else {
				await this.updateStoryFields(id, { position })
			}
			return { ok: true }
		},

		// Toggle priority - returns boolean since we don't need story back
		async togglePriority(id: string): Promise<boolean> {
			// Use lightweight state lookup instead of full story fetch
			const storyState = await this.getStoryState(id)
			if (!storyState) return false
			return this.updateStoryFields(id, { priority: !storyState.priority })
		},

		// Labels
		async getAllLabels(): Promise<Label[]> {
			const labels = await prisma.label.findMany({
				where: { projectId },
				orderBy: { name: 'asc' },
			})

			return labels.map(l => ({
				id: l.id,
				name: l.name,
				color: l.color,
			}))
		},

		async getLabelById(id: string): Promise<Label | undefined> {
			const label = await prisma.label.findUnique({
				where: { id },
			})

			if (!label || label.projectId !== projectId) {
				return undefined
			}

			return {
				id: label.id,
				name: label.name,
				color: label.color,
			}
		},

		// Case-insensitive match so "UI" and "ui" don't become two labels
		async findOrCreateLabel(name: string): Promise<Label> {
			const labels = await this.getAllLabels()
			const existing = findLabelByName(labels, name)
			if (existing) return existing
			const clean = normaliseLabelName(name)
			const label = await prisma.label.create({
				data: { projectId, name: clean, color: defaultLabelColor(clean) },
				select: { id: true, name: true, color: true },
			})
			changed()
			return label
		},

		async addLabelToStory(storyId: string, labelId: string): Promise<Story | undefined> {
			const [story, label] = await Promise.all([this.getStoryById(storyId), this.getLabelById(labelId)])

			if (!story || !label) return undefined
			if (story.labels.some(l => l.id === labelId)) return story

			// Add label via StoryLabel join table
			await prisma.storyLabel.create({
				data: {
					storyId,
					labelId,
				},
			})
			changed()

			return this.getStoryById(storyId)
		},

		async removeLabelFromStory(storyId: string, labelId: string): Promise<Story | undefined> {
			const story = await this.getStoryById(storyId)
			if (!story) return undefined

			// deleteMany so a double click doesn't throw on the second request
			await prisma.storyLabel.deleteMany({ where: { storyId, labelId } })
			changed()

			return this.getStoryById(storyId)
		},

		// Comments
		async addComment(storyId: string, content: string): Promise<Comment> {
			const comment = await prisma.comment.create({
				data: {
					storyId,
					content,
				},
			})
			changed()

			return {
				id: comment.id,
				content: comment.content,
				createdAt: comment.createdAt,
			}
		},

		async deleteComment(commentId: string): Promise<boolean> {
			try {
				await prisma.comment.delete({
					where: { id: commentId },
				})
				changed()
				return true
			} catch {
				return false
			}
		},

		// Stats
		async getStats(): Promise<{
			currentCount: number
			currentPoints: number
			backlogCount: number
			backlogPoints: number
			iceboxCount: number
			doneCount: number
		}> {
			const groups = await prisma.story.groupBy({
				by: ['state'],
				where: { projectId },
				_count: { _all: true },
				_sum: { points: true },
			})
			const sum = (match: (state: StoryState) => boolean) => {
				const matching = groups.filter(g => match(g.state as StoryState))
				return {
					count: matching.reduce((total, g) => total + g._count._all, 0),
					points: matching.reduce((total, g) => total + (g._sum.points ?? 0), 0),
				}
			}
			const current = sum(isCurrentColumnState)
			const backlog = sum(state => state === 'unstarted')

			return {
				currentCount: current.count,
				currentPoints: current.points,
				backlogCount: backlog.count,
				backlogPoints: backlog.points,
				iceboxCount: sum(state => state === 'unscheduled').count,
				doneCount: sum(state => state === 'accepted').count,
			}
		},
	}
}
