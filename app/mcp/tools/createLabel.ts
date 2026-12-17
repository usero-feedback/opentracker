import { z } from 'zod'
import { projectIdArg, requireProjectAccess } from '../access'
import { defineTool } from '../types'

/** Readable on the dark board as text and as a tinted chip. */
export const LABEL_COLORS = ['#60a5fa', '#34d399', '#fbbf24', '#f87171', '#a78bfa', '#f472b6', '#2dd4bf', '#fb923c'] as const

export function defaultLabelColor(name: string): string {
	let hash = 0
	for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
	return LABEL_COLORS[hash % LABEL_COLORS.length]
}

export const createLabel = defineTool({
	name: 'create_label',
	description:
		'Create a label in a project so create_story and update_story can apply it. Idempotent: if a label with this exact name exists it is returned unchanged with created: false.',
	inputSchema: {
		projectId: projectIdArg,
		name: z.string().trim().min(1).max(50).describe('Label name, e.g. "onboarding". Matched exactly elsewhere.'),
		color: z
			.string()
			.regex(/^#[0-9a-fA-F]{6}$/)
			.optional()
			.describe('Hex colour like #60a5fa. Omit for one picked from the name.'),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId)
		if (!access.ok) return { error: access.error }
		const select = { id: true, name: true, color: true } as const
		const existing = await ctx.prisma.label.findFirst({ where: { projectId: args.projectId, name: args.name }, select })
		if (existing) return { ok: { ...existing, created: false } }
		const label = await ctx.prisma.label.create({
			data: { projectId: args.projectId, name: args.name, color: args.color ?? defaultLabelColor(args.name) },
			select,
		})
		return { ok: { ...label, created: true } }
	},
})
