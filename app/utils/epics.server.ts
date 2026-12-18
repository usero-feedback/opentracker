import type { PrismaClient } from '@prisma/client'
import { projectChanged } from '~/live/notify.server'
import { epicProgress, rankPosition, type EpicStory, type EpicSummary } from './epics'
import { findLabelByName, normaliseLabelName } from './label-colors'
import type { EstimateRules } from './project-settings'
import { createTrackerDb, type StoryState, type StoryType } from './tracker-db.server'

type EpicResult = { ok: true; epicId: string } | { ok: false; error: string; status: number }

/** Priority order; ties only come from two people adding at once. */
export const EPIC_ORDER = [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] as const

/** The project's epics in priority order, each with its progress. */
export async function listEpics(
	prisma: PrismaClient,
	projectId: string,
	rules: Pick<EstimateRules, 'estimateBugsAndChores'>,
): Promise<EpicSummary[]> {
	const [epics, links, stories] = await Promise.all([
		prisma.epic.findMany({
			where: { projectId },
			orderBy: [...EPIC_ORDER],
			select: { id: true, labelId: true, description: true, label: { select: { name: true, color: true } } },
		}),
		prisma.storyLabel.findMany({
			where: { label: { epic: { is: { projectId } } } },
			select: { storyId: true, labelId: true },
		}),
		prisma.story.findMany({
			where: { projectId, labels: { some: { label: { epic: { is: { projectId } } } } } },
			select: { id: true, type: true, state: true, points: true },
		}),
	])
	const storyById = new Map(
		stories.map(s => [s.id, { type: s.type as StoryType, state: s.state as StoryState, points: s.points }]),
	)
	const byLabel = new Map<string, EpicStory[]>()
	for (const { storyId, labelId } of links) {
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

async function otherPositions(prisma: PrismaClient, projectId: string, exceptId: string | null): Promise<number[]> {
	const epics = await prisma.epic.findMany({
		where: { projectId },
		orderBy: [...EPIC_ORDER],
		select: { id: true, position: true },
	})
	return epics.filter(e => e.id !== exceptId).map(e => e.position)
}

/** Makes an epic of the label with this name, creating the label if needed; last unless given a rank. */
export async function createEpic(
	prisma: PrismaClient,
	projectId: string,
	input: { name: string; description?: string; rank?: number },
): Promise<EpicResult> {
	const label = await createTrackerDb(prisma, projectId).findOrCreateLabel(input.name)
	const taken = { ok: false as const, error: `There is already an epic called "${label.name}".`, status: 409 }
	const [existing, others] = await Promise.all([
		prisma.epic.findUnique({ where: { labelId: label.id }, select: { id: true } }),
		otherPositions(prisma, projectId, null),
	])
	if (existing) return taken
	const epicId = crypto.randomUUID()
	try {
		await prisma.epic.create({
			data: {
				id: epicId,
				projectId,
				labelId: label.id,
				position: rankPosition(others, input.rank ?? others.length + 1),
				description: input.description?.trim() ? input.description : null,
			},
		})
	} catch (error) {
		// Two people adding the same epic at once: the label is unique, so the second one loses
		if (await prisma.epic.findUnique({ where: { labelId: label.id }, select: { id: true } })) return taken
		throw error
	}
	projectChanged(prisma, projectId)
	return { ok: true, epicId }
}

/** Renaming renames the label, on every story that has it. */
export async function updateEpic(
	prisma: PrismaClient,
	projectId: string,
	epicId: string,
	changes: { name?: string; description?: string; rank?: number },
): Promise<EpicResult> {
	const [epic, labels] = await Promise.all([
		prisma.epic.findFirst({ where: { id: epicId, projectId }, select: { labelId: true } }),
		changes.name === undefined ? [] : prisma.label.findMany({ where: { projectId }, select: { id: true, name: true } }),
	])
	if (!epic) return { ok: false, error: 'Epic not found', status: 404 }
	if (changes.name !== undefined) {
		const clash = findLabelByName(
			labels.filter(l => l.id !== epic.labelId),
			changes.name,
		)
		if (clash) return { ok: false, error: `There is already a label called "${clash.name}".`, status: 409 }
		await prisma.label.updateMany({
			where: { id: epic.labelId, projectId },
			data: { name: normaliseLabelName(changes.name) },
		})
	}
	if (changes.description !== undefined || changes.rank !== undefined) {
		const description = changes.description === undefined ? undefined : changes.description.trim() ? changes.description : null
		const position =
			changes.rank === undefined ? undefined : rankPosition(await otherPositions(prisma, projectId, epicId), changes.rank)
		await prisma.epic.updateMany({ where: { id: epicId, projectId }, data: { description, position } })
	}
	projectChanged(prisma, projectId)
	return { ok: true, epicId }
}

/** Removes the epic only; its label stays on its stories. */
export async function deleteEpic(prisma: PrismaClient, projectId: string, epicId: string): Promise<boolean> {
	const { count } = await prisma.epic.deleteMany({ where: { id: epicId, projectId } })
	if (count > 0) projectChanged(prisma, projectId)
	return count > 0
}
