import { isRealDate } from '~/utils/deadline'
import { emailName } from '~/utils/person-name'
import type { HistoryEntry } from '~/utils/story-events.server'

export type ChangeDetail = 'lines' | 'text' | null

const STATE_VERBS: Record<string, string> = {
	started: 'started this',
	finished: 'finished this',
	delivered: 'delivered this',
	accepted: 'accepted this',
	rejected: 'rejected this',
	unscheduled: 'moved this to the icebox',
	closed: 'closed this',
}

const quote = (value: string) => `“${value.length > 80 ? `${value.slice(0, 79)}…` : value}”`

function formatDate(iso: string): string {
	if (!isRealDate(iso)) return iso
	return new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

function stateText(from: string | null, to: string | null): string {
	if (from === 'closed') return 'reopened this'
	if (to === 'unstarted') return from === 'unscheduled' ? 'planned this' : 'moved this back to planned'
	if (to === 'started' && from === 'rejected') return 'restarted this'
	const verb: string | undefined = to === null ? undefined : STATE_VERBS[to]
	return verb ?? `changed the state to ${to ?? 'none'}`
}

/** What the actor did, as the rest of the line after their name, and whether the change opens to show its text. */
export function describeChange(
	entry: Pick<HistoryEntry, 'field' | 'oldValue' | 'newValue' | 'valueName'> & { valuesHidden?: boolean },
): {
	text: string
	detail: ChangeDetail
} {
	const { oldValue: from, newValue: to } = entry
	const nameOf = (email: string) => entry.valueName ?? emailName(email)
	const hidden = entry.valuesHidden === true
	switch (entry.field) {
		case 'created':
			return { text: 'created this', detail: null }
		case 'title':
			return { text: 'renamed this', detail: hidden ? null : 'text' }
		case 'description':
			if (hidden) return { text: 'edited the description', detail: null }
			if (!from) return { text: 'added a description', detail: 'lines' }
			if (!to) return { text: 'cleared the description', detail: 'lines' }
			return { text: 'edited the description', detail: 'lines' }
		case 'type':
			return { text: `changed type ${from ?? 'none'} → ${to ?? 'none'}`, detail: null }
		case 'points':
			if (from === null) return { text: `estimated this at ${to} ${to === '1' ? 'point' : 'points'}`, detail: null }
			if (to === null) return { text: `cleared the estimate (was ${from})`, detail: null }
			return { text: `changed points ${from} → ${to}`, detail: null }
		case 'priority':
			return { text: to === 'true' ? 'marked this priority' : 'removed priority', detail: null }
		case 'deadline':
			if (from === null) return { text: `set the deadline to ${formatDate(to ?? '')}`, detail: null }
			if (to === null) return { text: 'cleared the deadline', detail: null }
			return { text: `moved the deadline ${formatDate(from)} → ${formatDate(to)}`, detail: null }
		case 'blockedReason':
			if (from === null) return { text: `blocked this: ${quote(to ?? '')}`, detail: null }
			if (to === null) return { text: 'unblocked this', detail: null }
			return { text: 'changed why this is blocked', detail: 'text' }
		case 'proofUrl':
			if (hidden) return { text: 'changed the proof link', detail: null }
			if (from === null) return { text: 'added a proof link', detail: 'text' }
			if (to === null) return { text: 'removed the proof link', detail: 'text' }
			return { text: 'changed the proof link', detail: 'text' }
		case 'state':
			return { text: stateText(from, to), detail: null }
		case 'label':
			return to !== null ? { text: `added label ${to}`, detail: null } : { text: `removed label ${from ?? ''}`, detail: null }
		case 'imported':
			// Opens to name the people who aren't on this project
			return { text: 'imported this from an export', detail: hidden || to === null ? null : 'text' }
		case 'project':
			if (hidden || from === null || to === null) return { text: 'moved this here from another project', detail: null }
			return { text: `moved this from ${from} to ${to}`, detail: null }
		case 'owner':
			if (hidden) return { text: 'changed the owners', detail: null }
			return to !== null
				? { text: `added owner ${nameOf(to)}`, detail: null }
				: { text: `removed owner ${nameOf(from ?? '')}`, detail: null }
		case 'requester':
			if (hidden || to === null) return { text: 'changed the requester', detail: null }
			return { text: `changed the requester to ${nameOf(to)}`, detail: null }
		case 'position':
			// Reads "up, above TR-5 Add tax"; opens to show where it stood before
			return { text: to === null ? 'moved this in the list' : `moved this ${to}`, detail: from === null ? null : 'text' }
		case 'blocker':
			if (hidden) return { text: 'changed the blockers', detail: null }
			return to !== null ? { text: `added blocker ${to}`, detail: null } : { text: `removed blocker ${from ?? ''}`, detail: null }
	}
	entry.field satisfies never
	// A server newer than this tab can send a kind of change it doesn't know
	return { text: 'changed this', detail: null }
}
