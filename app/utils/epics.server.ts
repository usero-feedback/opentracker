import type { PrismaClient } from '@prisma/client'
import { projectChanged } from '~/live/notify.server'
import { epicProgress, placeAtRank, type EpicStory, type EpicSummary } from './epics'
import { findLabelByName, normaliseLabelName } from './label-colors'
import { splitEvery } from './pivotal-import/chunks'
import type { EstimateRules } from './project-settings'
import type { Actor } from './story-events.server'
import { createTrackerDb, type Label, type StoryState, type StoryType } from './tracker-db.server'
import { queueWebhook, type EpicChange } from '~/webhooks/queue.server'

type EpicResult = { ok: true; epicId: string } | { ok: false; error: string; status: number }

// D1 binds at most about 98 values in a query; the story read also binds the project
const LABELS_PER_QUERY = 90

const EPIC_VALUES_SELECT = { labelId: true, description: true, label: { select: { name: true } } } as const

/** Priority order. */
export const EPIC_ORDER = [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] as const

/** The project's epics in priority order, each with its progress. */
export async function listEpics(
	prisma: PrismaClient,
	projectId: string,
	rules: Pick<EstimateRules, 'estimateBugsAndChores'>,
	/** The project's labels, for a caller that reads them anyway */
	labelsRead: Promise<Label[]> = createTrackerDb(prisma, projectId).getAllLabels(),
): Promise<EpicSummary[]> {
	const [rows, labels] = await Promise.all([
		prisma.epic.findMany({
			where: { projectId },
			orderBy: [...EPIC_ORDER],
			select: { id: true, labelId: true, description: true },
		}),
		// Beside the epics, not selected through them, which would wait for them first
		labelsRead,
	])
	const labelById = new Map(labels.map(l => [l.id, l]))
	const epics = rows.flatMap(epic => {
		const label = labelById.get(epic.labelId)
		return label ? [{ ...epic, label }] : []
	})
	if (epics.length === 0) return []
	const pages = await Promise.all(
		splitEvery(
			epics.map(e => e.labelId),
			LABELS_PER_QUERY,
		).map(labelIds =>
			Promise.all([
				prisma.storyLabel.findMany({ where: { labelId: { in: labelIds } }, select: { storyId: true, labelId: true } }),
				prisma.story.findMany({
					// Not a plain `in`: SQLite then probes every label for every story instead of reading the story's own labels
					where: { projectId, labels: { some: { NOT: { labelId: { notIn: labelIds } } } } },
					select: { id: true, type: true, state: true, points: true },
				}),
			]),
		),
	)
	const storyById = new Map(
		pages
			.flatMap(([, stories]) => stories)
			.map(s => [s.id, { type: s.type as StoryType, state: s.state as StoryState, points: s.points }]),
	)
	const byLabel = new Map<string, EpicStory[]>()
	for (const { storyId, labelId } of pages.flatMap(([links]) => links)) {
		const story = storyById.get(storyId)
		if (!story) continue
		const inEpic = byLabel.get(labelId)
		if (inEpic) inEpic.push(story)
		else byLabel.set(labelId, [story])
	}
	return epics.map(epic => ({
		id: epic.id,
		labelId: epic.labelId,
		name: epic.label.name,
		color: epic.label.color,
		description: epic.description,
		progress: epicProgress(byLabel.get(epic.labelId) ?? [], rules),
	}))
}

/** Makes room at a rank (null is last) and returns the position to save there, with the ranks it moves from (0 for a new epic) and to. */
async function positionAtRank(
	prisma: PrismaClient,
	projectId: string,
	epicId: string,
	rank: number | null,
): Promise<{ position: number; from: number; to: number }> {
	const epics = await prisma.epic.findMany({
		where: { projectId },
		orderBy: [...EPIC_ORDER],
		select: { id: true, position: true },
	})
	const others = epics.filter(e => e.id !== epicId)
	// A random spot between the neighbours, so two people adding or moving at once don't share a position
	const { position, shifted } = placeAtRank(others, rank ?? others.length + 1, 0.25 + Math.random() / 2)
	// Bottom first, so nothing passes its neighbour on the way
	for (const epic of shifted.reverse()) {
		await prisma.epic.updateMany({ where: { id: epic.id, projectId }, data: { position: epic.position } })
	}
	const last = others.length + 1
	return { position, from: epics.findIndex(e => e.id === epicId) + 1, to: Math.min(rank ?? last, last) }
}

/** Makes an epic of the label with this name, creating the label if needed; last unless given a rank. */
export async function createEpic(
	prisma: PrismaClient,
	projectId: string,
	input: { name: string; description?: string; rank?: number },
	actor: Actor,
): Promise<EpicResult> {
	const label = await createTrackerDb(prisma, projectId).findOrCreateLabel(input.name)
	const taken = { ok: false as const, error: `There is already an epic called "${label.name}".`, status: 409 }
	if (await prisma.epic.findUnique({ where: { labelId: label.id }, select: { id: true } })) return taken
	const epicId = crypto.randomUUID()
	projectChanged(prisma, projectId, 'everything')
	const { position } = await positionAtRank(prisma, projectId, epicId, input.rank ?? null)
	const description = input.description?.trim() ? input.description : null
	try {
		await prisma.epic.create({ data: { id: epicId, projectId, labelId: label.id, position, description } })
	} catch (error) {
		// Two people adding the same epic at once: the label is unique, so the second one loses
		if (await prisma.epic.findUnique({ where: { labelId: label.id }, select: { id: true } })) return taken
		throw error
	}
	queueWebhook(prisma, projectId, actor, {
		kind: 'epic',
		epic: { id: epicId, name: label.name, description },
		changes: [{ field: 'created', from: null, to: label.name }],
	})
	return { ok: true, epicId }
}

/** Renaming renames the label, on every story that has it. */
export async function updateEpic(
	prisma: PrismaClient,
	projectId: string,
	epicId: string,
	changes: { name?: string; description?: string; rank?: number },
	actor: Actor,
): Promise<EpicResult> {
	const [epic, labels] = await Promise.all([
		prisma.epic.findFirst({ where: { id: epicId, projectId }, select: EPIC_VALUES_SELECT }),
		changes.name === undefined ? [] : prisma.label.findMany({ where: { projectId }, select: { id: true, name: true } }),
	])
	if (!epic) return { ok: false, error: 'Epic not found', status: 404 }
	const after = { id: epicId, name: epic.label.name, description: epic.description }
	projectChanged(prisma, projectId, 'everything')
	const sent: EpicChange[] = []
	if (changes.name !== undefined) {
		const clash = findLabelByName(
			labels.filter(l => l.id !== epic.labelId),
			changes.name,
		)
		if (clash) return { ok: false, error: `There is already a label called "${clash.name}".`, status: 409 }
		after.name = normaliseLabelName(changes.name)
		await prisma.label.updateMany({ where: { id: epic.labelId, projectId }, data: { name: after.name } })
		sent.push({ field: 'name', from: epic.label.name, to: after.name })
	}
	if (changes.description !== undefined || changes.rank !== undefined) {
		if (changes.description !== undefined) {
			after.description = changes.description.trim() ? changes.description : null
			sent.push({ field: 'description', from: epic.description, to: after.description })
		}
		const placed = changes.rank === undefined ? undefined : await positionAtRank(prisma, projectId, epicId, changes.rank)
		if (placed) sent.push({ field: 'position', from: placed.from, to: placed.to })
		await prisma.epic.updateMany({
			where: { id: epicId, projectId },
			data: { description: changes.description === undefined ? undefined : after.description, position: placed?.position },
		})
	}
	const differing = sent.filter(change => change.from !== change.to)
	if (differing.length > 0) queueWebhook(prisma, projectId, actor, { kind: 'epic', epic: after, changes: differing })
	return { ok: true, epicId }
}

/** Removes the epic only; its label stays on its stories. */
export async function deleteEpic(prisma: PrismaClient, projectId: string, epicId: string, actor: Actor): Promise<boolean> {
	const epic = await prisma.epic.findFirst({ where: { id: epicId, projectId }, select: EPIC_VALUES_SELECT })
	projectChanged(prisma, projectId, 'everything')
	const { count } = await prisma.epic.deleteMany({ where: { id: epicId, projectId } })
	if (!epic || count === 0) return false
	queueWebhook(prisma, projectId, actor, {
		kind: 'epic',
		epic: { id: epicId, name: epic.label.name, description: epic.description },
		changes: [{ field: 'deleted', from: epic.label.name, to: null }],
	})
	return true
}
