import { z } from 'zod'
import { keepTheirTicks } from './tasks'

export type DraftField = 'title' | 'description' | 'comment'

// Text typed into a story that the server has not confirmed yet
const DraftSchema = z.object({
	text: z.string(),
	// The saved value the typing started from
	base: z.string(),
	// Earlier versions already sent; any of them may have been saved without us hearing back
	sent: z.array(z.string()),
})
export type Draft = z.infer<typeof DraftSchema>

const StoredDraft = DraftSchema.extend({ userId: z.string().nullable() })

const SENT_MAX = 5

export function markSent(draft: Draft): Draft {
	if (draft.sent.at(-1) === draft.text) return draft
	return { ...draft, sent: [...draft.sent, draft.text].slice(-SENT_MAX) }
}

const trimmed = (field: DraftField, text: string) => (field === 'description' ? text : text.trim())

// The saved text is this version, give or take task boxes ticked since
function isVersion(field: DraftField, version: string, saved: string): boolean {
	if (trimmed(field, version) === trimmed(field, saved)) return true
	return field === 'description' && keepTheirTicks(version, saved, version) === saved
}

/** Which of these versions the saved text is, the last one first; undefined once someone else has changed it. */
export function savedVersion(field: DraftField, versions: readonly string[], saved: string): string | undefined {
	return [...versions].reverse().find(version => isVersion(field, version, saved))
}

/** Someone else changed the saved text since the typing started, so saving the draft would overwrite them. */
export function isOvertaken(field: DraftField, draft: Draft, saved: string): boolean {
	if (trimmed(field, draft.text) === trimmed(field, draft.base)) return false
	return savedVersion(field, [draft.text, draft.base, ...draft.sent], saved) === undefined
}

/** The draft holds nothing the saved text doesn't. */
export function isSettled(field: DraftField, draft: Draft, saved: string): boolean {
	if (trimmed(field, draft.text) === trimmed(field, saved)) return true
	if (trimmed(field, draft.text) === trimmed(field, draft.base)) return true
	// Saved, then a task was ticked on top; against an unchanged base the ticks are the draft's own
	return draft.sent.includes(draft.text) && saved !== draft.base && isVersion(field, draft.text, saved)
}

/** What is left in the comment box once `sent` has been posted: anything typed after it. */
export function afterSending(box: string, sent: string): string {
	const rest = box.trimStart()
	return rest.startsWith(sent) ? rest.slice(sent.length).trimStart() : box
}

const draftKey = (storyId: string, field: DraftField) => `draft:${storyId}:${field}`

// Holds drafts when the browser refuses to store them, so a card that moves still keeps its text
const memory = new Map<string, string>()

function readRaw(key: string): string | null {
	const held = memory.get(key)
	if (held !== undefined) return held
	try {
		return localStorage.getItem(key)
	} catch {
		return null
	}
}

function removeRaw(key: string): void {
	memory.delete(key)
	try {
		localStorage.removeItem(key)
	} catch {
		// Nothing was stored
	}
}

/** Someone else's draft on a shared browser reads as none. */
export function readDraft(storyId: string, field: DraftField, userId: string | null): Draft | null {
	const raw = readRaw(draftKey(storyId, field))
	if (raw === null) return null
	try {
		const stored = StoredDraft.parse(JSON.parse(raw))
		return stored.userId === userId ? { text: stored.text, base: stored.base, sent: stored.sent } : null
	} catch {
		return null
	}
}

export function writeDraft(storyId: string, field: DraftField, userId: string | null, draft: Draft): void {
	const key = draftKey(storyId, field)
	const raw = JSON.stringify({ ...draft, userId })
	removeRaw(key)
	try {
		localStorage.setItem(key, raw)
	} catch {
		memory.set(key, raw)
	}
}

export function clearDraft(storyId: string, field: DraftField): void {
	removeRaw(draftKey(storyId, field))
}

const DraftSave = z.union([
	z.object({ type: z.literal('update'), storyId: z.string(), title: z.string() }),
	z.object({ type: z.literal('update'), storyId: z.string(), description: z.string() }),
	z.object({ type: z.literal('addComment'), storyId: z.string(), content: z.string() }),
])

/** Forgets the draft a board save carried, unless more was typed since. Works after its card has gone. */
export function clearSavedDraft(payload: unknown): void {
	const save = DraftSave.safeParse(payload)
	if (!save.success) return
	const [field, text]: [DraftField, string] =
		'content' in save.data
			? ['comment', save.data.content]
			: 'title' in save.data
				? ['title', save.data.title]
				: ['description', save.data.description]
	const raw = readRaw(draftKey(save.data.storyId, field))
	if (raw === null) return
	try {
		const stored = StoredDraft.parse(JSON.parse(raw))
		if (trimmed(field, stored.text) === trimmed(field, text)) clearDraft(save.data.storyId, field)
	} catch {
		clearDraft(save.data.storyId, field)
	}
}
