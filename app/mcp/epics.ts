import { z } from 'zod'
import { EPIC_NAME_MAX, epicRankArg, totalOf, type EpicSummary } from '~/utils/epics'
import { listEpics } from '~/utils/epics.server'
import { loadEstimateRules } from '~/utils/project-settings.server'
import type { McpContext } from './types'

export const epicNameMcpArg = z
	.string()
	.trim()
	.min(1)
	.max(EPIC_NAME_MAX)
	.regex(/^[^,]+$/, 'Epic names cannot contain commas')
export const epicDescriptionMcpArg = z.string().max(20_000)
export const epicPositionArg = epicRankArg.describe('Priority, 1 is the top; anything past the end means last.')

function serializeEpic(ctx: McpContext, projectId: string, epic: EpicSummary, index: number) {
	const { stories, points, unestimated } = epic.progress
	return {
		id: epic.id,
		// Also the name of its label
		name: epic.name,
		description: epic.description,
		position: index + 1,
		stories: { total: totalOf(stories), ...stories },
		points: { total: totalOf(points), ...points },
		unestimated,
		url: `${ctx.dashboardUrl}/tracker/${projectId}?epic=${epic.id}`,
	}
}

export async function projectEpics(ctx: McpContext, projectId: string) {
	const epics = await listEpics(ctx.prisma, projectId, await loadEstimateRules(ctx.prisma, projectId))
	return epics.map((epic, index) => serializeEpic(ctx, projectId, epic, index))
}

export async function projectEpic(ctx: McpContext, projectId: string, epicId: string) {
	return (await projectEpics(ctx, projectId)).find(epic => epic.id === epicId)
}
