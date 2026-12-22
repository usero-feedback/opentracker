import { z } from 'zod'
import {
	agentDb,
	labelNamesArg,
	ownersArg,
	pointsArg,
	POINTS_HELP,
	projectIdArg,
	requesterArg,
	requireProjectAccess,
	resolveLabels,
	resolveOwnerArgs,
	resolveMemberArg,
	serializeStory,
	storyIdArg,
	storyStateArg,
	storyTypeArg,
} from '../access'
import { BLOCKED_REASON_MAX } from '~/utils/blocked'
import { MAX_BLOCKERS } from '~/utils/blockers'
import { deadlineArg } from '~/utils/deadline'
import { isEstimable, pointsRefusal } from '~/utils/project-settings'
import { loadEstimateRules } from '~/utils/project-settings.server'
import { proofUrlArg } from '~/utils/proof-url'
import { REJECTION_REASON_MAX, rejectionComment } from '~/utils/rejection'
import { applyStoryState } from '~/utils/story-state'
import { defineTool } from '../types'

export const updateStory = defineTool({
	name: 'update_story',
	description:
		'Edit a story: any subset of title, description, type, points, labels (replaces the full set), blockedReason, blockedBy (replaces the full set), deadline (releases only), proofUrl, owners (replaces the full set), requester and state. To change where a story stands in the backlog or icebox use reorder_story. A state change uses the same transition the board buttons use, so the story moves to the same column position the UI would give it: out of the icebox into the current iteration, started, finished, delivered and rejected to the top of their group, accepted to Done, unscheduled back to the icebox. Intermediate states are not required (unstarted to finished is fine). Starting a story shows this API key\'s name on its card, and when the story has no owners its owner becomes this key\'s user; pass owners in the same call to start it for someone else. Owners and requester are emails or "me"; the story returns owners as emails. When you finish or deliver, pass proofUrl with the PR or preview URL so the reviewer can open it from the card. Rejecting takes an optional reason, saved as a "Rejected: " comment and returned as rejectionReason. A story waiting for other stories in the project gets their ids in blockedBy: it unblocks by itself when they are accepted, so use blockedReason only for what no story covers. A story cannot wait for itself, nor for one that already waits for it. Tasks are markdown checkbox lines in the description ("- [ ] todo", "- [x] done"); the board shows them as a checklist, so tick one by rewriting its line. Returns the updated story.',
	inputSchema: {
		projectId: projectIdArg,
		storyId: storyIdArg,
		title: z.string().trim().min(1).max(500).optional(),
		description: z.string().max(20_000).optional(),
		type: storyTypeArg.optional(),
		points: pointsArg.nullable().optional().describe(`${POINTS_HELP} null clears the estimate.`),
		labels: labelNamesArg.optional().describe('The complete new label set; [] removes all labels.'),
		blockedReason: z
			.string()
			.trim()
			.min(1)
			.max(BLOCKED_REASON_MAX)
			.nullable()
			.optional()
			.describe('Why the story is blocked, shown as a red mark on the board; next_story skips it. null clears the note.'),
		blockedBy: z
			.array(storyIdArg)
			.max(MAX_BLOCKERS)
			.optional()
			.describe(
				'Ids of the stories in this project it waits for: the complete new set; [] clears it. Each blocks until it is accepted.',
			),
		deadline: deadlineArg.nullable().optional().describe('YYYY-MM-DD, releases only. null clears it.'),
		state: storyStateArg
			.optional()
			.describe(
				'Target state. unscheduled = icebox, unstarted = current iteration not begun, started = work begun, finished = done, delivered = ready for review, accepted/rejected = reviewed.',
			),
		proofUrl: proofUrlArg
			.nullable()
			.optional()
			.describe('The PR or preview link (http or https) shown on the card for review; null clears it.'),
		reason: z
			.string()
			.trim()
			.min(1)
			.max(REJECTION_REASON_MAX)
			.optional()
			.describe('Only with state "rejected": what needs to change. Saved as a comment starting "Rejected: ".'),
		owners: ownersArg.optional(),
		requester: requesterArg.optional().describe('Who asked for the story: email of anyone on the project, or "me".'),
	},
	readOnly: false,
	handler: async (args, ctx) => {
		const access = await requireProjectAccess(ctx, args.projectId, 'write')
		if (!access.ok) return { error: access.error }
		const {
			projectId,
			storyId,
			state,
			labels: labelNames,
			reason,
			owners: ownerRefs,
			requester: requesterRef,
			blockedBy,
			...fields
		} = args
		if (Object.values({ state, labelNames, reason, ownerRefs, requesterRef, blockedBy, ...fields }).every(v => v === undefined)) {
			return {
				error:
					'Nothing to update: pass at least one of title, description, type, points, labels, blockedReason, blockedBy, deadline, proofUrl, owners, requester or state.',
			}
		}
		if (reason !== undefined && state !== 'rejected') return { error: 'reason only goes with state "rejected".' }
		const db = agentDb(ctx, projectId)
		const current = await db.getStoryById(storyId)
		if (!current) return { error: `Story ${storyId} not found in project ${projectId}.` }

		const type = fields.type ?? current.type
		if (type === 'release' && (fields.points ?? null) !== null)
			return { error: 'Releases cannot have points. Pass points: null or change the type.' }
		if (type !== 'release' && (fields.deadline ?? null) !== null) return { error: 'Only releases can have a deadline.' }
		const rules = await loadEstimateRules(ctx.prisma, projectId)
		const pointsError = fields.points === undefined || fields.points === null ? null : pointsRefusal(fields.points, type, rules)
		if (pointsError) return { error: pointsError }

		const updates: Parameters<typeof db.updateStory>[1] = {}
		if (fields.title !== undefined) updates.title = fields.title
		if (fields.description !== undefined) updates.description = fields.description
		if (fields.blockedReason !== undefined) updates.blockedReason = fields.blockedReason
		if (fields.type !== undefined) updates.type = fields.type
		// Same rule as the edit form: switching to a type that takes no points clears them.
		if (fields.type !== undefined && !isEstimable(fields.type, rules)) updates.points = null
		else if (fields.points !== undefined) updates.points = fields.points
		// Only releases have a deadline
		if (fields.type !== undefined && fields.type !== 'release') updates.deadline = null
		else if (fields.deadline !== undefined) updates.deadline = fields.deadline
		if (fields.proofUrl !== undefined) updates.proofUrl = fields.proofUrl
		if (labelNames !== undefined) {
			const resolved = await resolveLabels(ctx, projectId, labelNames)
			if (!resolved.ok) return { error: resolved.error }
			updates.labels = resolved.labels
		}
		// Resolve people and blockers before writing anything, so a bad email or id changes nothing
		const [owners, requester, blockers] = await Promise.all([
			ownerRefs === undefined ? null : resolveOwnerArgs(ctx, projectId, storyId, ownerRefs),
			requesterRef === undefined ? null : resolveMemberArg(ctx, projectId, requesterRef),
			blockedBy === undefined ? null : db.planBlockers(storyId, { set: blockedBy }),
		])
		if (owners && !owners.ok) return { error: owners.error }
		if (requester && !requester.ok) return { error: requester.error }
		if (blockers && !blockers.ok) return { error: blockers.error }

		// First, since it can still be refused when someone else closed a loop meanwhile
		if (blockers) {
			const saved = await db.applyBlockers(storyId, blockers)
			if (!saved.ok) return { error: saved.error }
		}

		if (Object.keys(updates).length > 0) await db.updateStory(storyId, updates)
		if (owners) await db.setOwners(storyId, owners.owners)
		if (requester) await db.setRequester(storyId, requester.member)

		// After owners, so a start with owners given keeps them instead of claiming the story
		if (state !== undefined) await applyStoryState(db, storyId, current, state)
		const comment = state === 'rejected' ? rejectionComment(reason) : null
		if (comment) await db.addComment(storyId, comment)

		const story = await db.getStoryById(storyId)
		if (!story) return { error: `Story ${storyId} disappeared during update.` }
		return { ok: serializeStory(ctx, access.project, story, false) }
	},
})
