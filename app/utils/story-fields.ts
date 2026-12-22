// What a history row can record; shared with the browser, which validates exports before importing them
export const STORY_FIELDS = [
	'created',
	'title',
	'description',
	'type',
	'points',
	'priority',
	'deadline',
	'blockedReason',
	'proofUrl',
	'state',
	'label',
	'project',
	// Values are the person's email
	'owner',
	'requester',
	'imported',
	// Its place in the list; the values are JSON, see story-moves.ts
	'position',
	// A story it waits for, as "TR-12"
	'blocker',
] as const
export type StoryField = (typeof STORY_FIELDS)[number]

export function isStoryField(value: string): value is StoryField {
	return (STORY_FIELDS as readonly string[]).includes(value)
}
