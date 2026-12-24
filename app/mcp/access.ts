import { z } from 'zod'
import { isBlocked } from '~/utils/blockers'
import { canEdit, canManage, isMemberRole, type MemberRole } from '~/utils/board-access'
import { MAX_OWNERS } from '~/utils/owners'
import { STATS_PROJECT_SELECT, type StatsProject } from '~/utils/overview.server'
import { resolveMember, resolveOwners } from '~/utils/owners.server'
import { emailName } from '~/utils/person-name'
import { ANY_SCALE_POINTS, countedPoints, pointScaleOf, scaleValues } from '~/utils/project-settings'
import { latestRejectionReason } from '~/utils/rejection'
import { keyActor, type Actor } from '~/utils/story-events.server'
import { createTrackerDb, type Comment, type Label, type Story, type StoryState, type StoryType } from '~/utils/tracker-db.server'
import type { McpContext } from './types'

export function agentActor(ctx: McpContext): Actor {
	return keyActor(ctx.user, ctx.user.apiKey)
}

/** The project's db acting as this API key: a story it starts and its history record the key, and what it writes records the key's user. */
export function agentDb(ctx: McpContext, projectId: string) {
	return createTrackerDb(ctx.prisma, projectId, { actor: agentActor(ctx) })
}

export const STORY_TYPES = ['feature', 'bug', 'chore', 'release'] as const satisfies readonly StoryType[]
export const STORY_STATES = [
	'unscheduled',
	'unstarted',
	'started',
	'finished',
	'delivered',
	'accepted',
	'rejected',
	'closed',
] as const satisfies readonly StoryState[]

export const projectIdArg = z.string().min(1).describe('The project id. Get it from list_projects.')
export const storyIdArg = z.string().min(1).describe('The story id (not the number). Get it from list_stories.')
export const storyTypeArg = z.enum(STORY_TYPES)
export const storyStateArg = z.enum(STORY_STATES)
/** Any scale's value; the handler then checks the project's own scale. */
export const pointsArg = z
	.number()
	.int()
	.min(0)
	.max(Math.max(...ANY_SCALE_POINTS))
export const POINTS_HELP =
	"A value on the project's point scale (list_projects gives pointValues: 0,1,2,3 linear, 0,1,2,4,8 powers of 2 or 0,1,2,3,5,8 Fibonacci). Bugs and chores take points only when the project's estimateBugsAndChores is true."
export const labelNamesArg = z.array(z.string().trim().min(1)).max(20).describe('Label names (exact, from list_labels).')
const personArg = z.string().trim().min(1).max(320)
export const ownersArg = z
	.array(personArg)
	.max(MAX_OWNERS)
	.describe(
		`Who is doing the story: emails of the project's owners or members, or "me" for this API key's user. At most ${MAX_OWNERS}; replaces the full set; [] clears it.`,
	)
export const requesterArg = personArg.describe('Email of anyone on the project, or "me".')

/** Owners by email or "me"; storyId null for a story not created yet. */
export async function resolveOwnerArgs(ctx: McpContext, projectId: string, storyId: string | null, owners: string[]) {
	return resolveOwners(ctx.prisma, projectId, storyId, { emails: owners, me: ctx.user.id })
}

/** Anyone on the project by email or "me". */
export async function resolveMemberArg(ctx: McpContext, projectId: string, email: string) {
	return resolveMember(ctx.prisma, projectId, { email, me: ctx.user.id })
}

/** read: any member; write: owners and members; manage: owners. */
export type ProjectNeed = 'read' | 'write' | 'manage'

/** What a story's JSON needs from its project. */
export interface StoryProject {
	id: string
	estimateBugsAndChores: boolean
}

/** 404-shaped for both "missing" and "not a member", same as the REST routes, so ids cannot be enumerated. */
export async function requireProjectAccess(
	ctx: McpContext,
	projectId: string,
	need: ProjectNeed,
): Promise<{ ok: true; role: MemberRole; project: StoryProject } | { ok: false; error: string }> {
	const member = await ctx.prisma.projectMember.findUnique({
		where: { projectId_userId: { projectId, userId: ctx.user.id } },
		select: { role: true, project: { select: { id: true, estimateBugsAndChores: true } } },
	})
	const role = member && isMemberRole(member.role) ? member.role : null
	if (!member || !role) {
		return { ok: false, error: `Project ${projectId} not found for this API key. Call list_projects for the ids you can access.` }
	}
	const refusal = roleRefusal(role, need)
	return refusal ? { ok: false, error: refusal } : { ok: true, role, project: member.project }
}

/** Why this role can't do it, or null when it can. */
export function roleRefusal(role: MemberRole, need: ProjectNeed): string | null {
	if (need === 'write' && !canEdit(role)) {
		return 'You are a viewer on this project, so you can read it but not change it. Ask a project owner to make you a member.'
	}
	if (need === 'manage' && !canManage(role)) {
		return `Only a project owner can do this; you are a ${role}.`
	}
	return null
}

export const projectNameArg = z.string().trim().min(1).max(200)
export const isPublicArg = z
	.boolean()
	.describe('true: anyone with the board URL can view it read-only. Only owners and members can change it.')

export const PROJECT_SELECT = { ...STATS_PROJECT_SELECT, name: true, isPublic: true, pointScale: true } as const

type ProjectRow = StatsProject & { name: string; isPublic: boolean; pointScale: string }

/** velocity is the one the board plans with, from projectVelocities. */
export function serializeProject(ctx: McpContext, project: ProjectRow, role: MemberRole, velocity: number | undefined) {
	const pointScale = pointScaleOf(project.pointScale)
	return {
		id: project.id,
		name: project.name,
		role,
		isPublic: project.isPublic,
		velocity: velocity ?? project.velocity,
		// What a project plans with until accepted stories give an average
		initialVelocity: project.velocity,
		iterationLengthDays: project.iterationLength,
		pointScale,
		pointValues: scaleValues(pointScale),
		estimateBugsAndChores: project.estimateBugsAndChores,
		createdAt: project.createdAt.toISOString(),
		url: `${ctx.dashboardUrl}/tracker/${project.id}`,
	}
}

/** Long text cut to its start, ending in "…". */
export function clip<T extends string | null>(value: T, max: number): T | string {
	return value !== null && value.length > max ? `${value.slice(0, max)}…` : value
}

export function storyUrl(ctx: McpContext, projectId: string, number: number): string {
	return `${ctx.dashboardUrl}/tracker/${projectId}?story=${number}`
}

/** Resolves label names to rows; an unknown name is an error, not a silent drop, so the agent never believes it was applied. */
export async function resolveLabels(
	ctx: McpContext,
	projectId: string,
	names: string[],
): Promise<{ ok: true; labels: Label[] } | { ok: false; error: string }> {
	const unique = [...new Set(names)]
	if (unique.length === 0) return { ok: true, labels: [] }
	const rows = await ctx.prisma.label.findMany({
		where: { projectId, name: { in: unique } },
		select: { id: true, name: true, color: true },
	})
	const found = new Set(rows.map(l => l.name))
	const missing = unique.filter(n => !found.has(n))
	if (missing.length > 0) {
		return {
			ok: false,
			error: `Unknown label(s): ${missing.join(', ')}. Call list_labels for the labels in this project, or create_label to add one.`,
		}
	}
	return { ok: true, labels: rows }
}

/** author stays the part of the email before the @ (or the GitHub login); authorName is what the board calls them, agent the key that wrote it. */
export function commentAuthor({ author, authorEmail, agent }: Comment) {
	return { author: authorEmail === null ? author : emailName(authorEmail), authorName: author, agent }
}

export function serializeStory(ctx: McpContext, project: StoryProject, story: Story, includeComments: boolean) {
	return {
		id: story.id,
		number: story.number,
		pivotalId: story.pivotalId,
		title: story.title,
		description: story.description,
		type: story.type,
		state: story.state,
		// As the board shows them: none on a bug or chore the project doesn't estimate
		points: countedPoints(story, project),
		priority: story.priority,
		iteration: story.iteration,
		deadline: story.deadline,
		acceptedAt: story.acceptedAt?.toISOString() ?? null,
		finishedAt: story.finishedAt?.toISOString() ?? null,
		blocked: isBlocked(story),
		blockedReason: story.blockedReason,
		blockedBy: (story.blockers ?? []).map(({ id, number, title, state }) => ({ id, number, title, state })),
		startedAt: story.startedAt?.toISOString() ?? null,
		startedBy: story.startedBy,
		// The part of the email before the @, as before people could choose a name
		requestedBy: story.requestedByEmail === null ? story.requestedBy : emailName(story.requestedByEmail),
		requestedByName: story.requestedBy,
		// Emails, so they can be passed straight back as owners
		owners: story.owners.flatMap(o => (o.email === null ? [] : [o.email])),
		ownerNames: story.owners.flatMap(o => (o.name === null ? [] : [o.name])),
		proofUrl: story.proofUrl,
		// Every caller loads at least the "Rejected: " comments of a rejected story
		rejectionReason: story.state === 'rejected' ? latestRejectionReason(story.comments ?? [], story.rejectedAt) : null,
		labels: story.labels.map(l => l.name),
		commentCount: story.commentCount,
		...(includeComments
			? {
					comments: (story.comments ?? []).map(c => ({
						id: c.id,
						content: c.content,
						...commentAuthor(c),
						createdAt: c.createdAt.toISOString(),
					})),
				}
			: {}),
		createdAt: story.createdAt.toISOString(),
		updatedAt: story.updatedAt.toISOString(),
		url: storyUrl(ctx, project.id, story.number),
	}
}
