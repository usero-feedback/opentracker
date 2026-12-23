import { z } from 'zod'
import { BLOCKED_REASON_MAX } from './blocked'
import { deadlineArg } from './deadline'
import { findLabelByName } from './label-colors'
import { isEstimable, pointsRefusal } from './project-settings'
import { proofUrlArg } from './proof-url'
import { applyStoryState } from './story-state'
import { canRevert, isStoryField } from './story-events.server'
import type { createTrackerDb, StoryEdits } from './tracker-db.server'

type TrackerDb = ReturnType<typeof createTrackerDb>
type RevertResult = { ok: true } | { error: string; status: number }

const StoryTypeValue = z.enum(['feature', 'bug', 'chore', 'release'])
const StoryStateValue = z.enum(['unscheduled', 'unstarted', 'started', 'finished', 'delivered', 'accepted', 'rejected', 'closed'])
const PointsValue = z.coerce.number().int().min(0)
// An imported file can put any text in a story's history, so old values pass the checks an edit does
const DeadlineValue = deadlineArg.nullable()
const BlockedValue = z.string().trim().min(1).max(BLOCKED_REASON_MAX).nullable()
const ProofValue = proofUrlArg.nullable()

/** Sets the field an event changed back to its old value through the usual write paths, so the revert is recorded too. */
export async function revertStoryEvent(db: TrackerDb, eventId: string): Promise<RevertResult> {
	const event = await db.getStoryEvent(eventId)
	if (!event || !isStoryField(event.field)) return { error: 'Change not found', status: 404 }
	const story = await db.getStoryById(event.storyId)
	if (!story) return { error: 'Story not found', status: 404 }

	const current = { ...story, labels: story.labels.map(l => l.name) }
	const change = { field: event.field, oldValue: event.oldValue, newValue: event.newValue }
	if (!canRevert(change, current)) return { error: 'Nothing to revert: the story already has that value.', status: 409 }

	const old = event.oldValue
	const edits: StoryEdits = {}
	switch (event.field) {
		case 'state': {
			const to = StoryStateValue.safeParse(old)
			if (!to.success) return { error: 'Cannot revert this change', status: 400 }
			await applyStoryState(db, story.id, story, to.data)
			return { ok: true }
		}
		case 'priority':
			await db.updateStoryFields(story.id, { priority: old === 'true' })
			return { ok: true }
		case 'label': {
			if (old === null) {
				const added = story.labels.find(l => l.name === event.newValue)
				if (added) await db.removeLabelFromStory(story.id, added.id)
			} else {
				// A label deleted since is not brought back behind the owner's back
				const label = findLabelByName(await db.getAllLabels(), old)
				if (!label) return { error: `The label "${old}" no longer exists. Create it again to add it back.`, status: 409 }
				await db.addLabelToStory(story.id, label.id)
			}
			return { ok: true }
		}
		case 'title':
			if (old === null || old.trim() === '') return { error: 'Cannot revert this change', status: 400 }
			edits.title = old
			break
		case 'description':
			edits.description = old ?? ''
			break
		case 'type': {
			const type = StoryTypeValue.safeParse(old)
			if (!type.success) return { error: 'Cannot revert this change', status: 400 }
			edits.type = type.data
			// Same rules as an edit: a type the project doesn't estimate drops its points, and only releases have a deadline
			if (!isEstimable(type.data, await db.estimateRules())) edits.points = null
			if (type.data !== 'release') edits.deadline = null
			break
		}
		case 'points': {
			if (old === null) {
				edits.points = null
				break
			}
			const points = PointsValue.safeParse(old)
			if (!points.success) return { error: 'Cannot revert this change', status: 400 }
			// The scale may have changed since
			const refusal = pointsRefusal(points.data, story.type, await db.estimateRules())
			if (refusal) return { error: refusal, status: 409 }
			edits.points = points.data
			break
		}
		case 'deadline':
			if (!DeadlineValue.safeParse(old).success) return { error: 'Cannot revert this change', status: 400 }
			edits.deadline = old
			break
		case 'blockedReason':
			if (!BlockedValue.safeParse(old).success) return { error: 'Cannot revert this change', status: 400 }
			edits.blockedReason = old
			break
		case 'proofUrl':
			if (!ProofValue.safeParse(old).success) return { error: 'Cannot revert this change', status: 400 }
			edits.proofUrl = old
			break
		case 'created':
		case 'project':
		case 'imported':
		case 'position':
		case 'blocker':
			return { error: 'Cannot revert this change', status: 400 }
	}
	await db.updateStory(story.id, edits)
	return { ok: true }
}
