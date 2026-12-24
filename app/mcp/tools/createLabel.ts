import { z } from 'zod'
import { projectChanged } from '~/live/notify.server'
import { projectIdArg, requireProjectAccess } from '../access'
import { defaultLabelColor } from '~/utils/label-colors'
import { defineTool } from '../types'

export { LABEL_COLORS, defaultLabelColor } from '~/utils/label-colors'

export const createLabel = defineTool({
	name: 'create_label',
	description:
		'Create a label in a project so create_story and update_story can apply it. Idempotent: if a label with this exact name exists it is returned unchanged with created: false.',
	inputSchema: {
		projectId: projectIdArg,
		name: z
			.string()
			.trim()
			.min(1)
			.max(50)
			.regex(/^[^,]+$/, 'Label names cannot contain commas')
			.describe('Label name, e.g. "onboarding", no commas. Matched exactly elsewhere.'),
		color: z
			.string()
			.regex(/^#[0-9a-fA-F]{6}$/)
			.optional()
			.describe('Hex colour like #60a5fa. Omit for one picked from the name.'),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'write')
		if (!access.ok) return { error: access.error }
		const select = { id: true, name: true, color: true } as const
		const existing = await ctx.prisma.label.findFirst({ where: { projectId: args.projectId, name: args.name }, select })
		if (existing) return { ok: { ...existing, created: false } }
		projectChanged(ctx.prisma, args.projectId, [])
		const label = await ctx.prisma.label.create({
			data: { projectId: args.projectId, name: args.name, color: args.color ?? defaultLabelColor(args.name) },
			select,
		})
		return { ok: { ...label, created: true } }
	},
})
