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
	// The story's updatedAt when the page closed on this draft, sending it with nobody left to hear the answer
	leftAt: z.string().optional(),
})
export type Draft = z.infer<typeof DraftSchema>

const StoredDraft = DraftSchema.extend({
	// The tab it is being typed in, until that page goes
	tab: z.string().nullable(),
	at: z.number(),
})
type StoredDraft = z.infer<typeof StoredDraft>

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

/** Sent as the page closed, and the story has changed since: it was saved then undone, so sending it again would redo it. */
export function isSpent(field: DraftField, draft: Draft, saved: string, updatedAt: string): boolean {
	if (draft.leftAt === undefined || draft.leftAt === updatedAt) return false
	// Over someone else's text nothing is sent unasked, so both can still be shown
	return !isOvertaken(field, draft, saved)
}

/** What is left in the comment box once `sent` has been posted: anything typed after it. */
export function afterSending(box: string, sent: string): string {
	const rest = box.trimStart()
	return rest.startsWith(sent) ? rest.slice(sent.length).trimStart() : box
}

const draftKey = (storyId: string, field: DraftField, userId: string | null) => `draft:${userId ?? ''}:${storyId}:${field}`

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

function writeRaw(key: string, stored: StoredDraft): void {
	const raw = JSON.stringify(stored)
	removeRaw(key)
	try {
		localStorage.setItem(key, raw)
	} catch {
		memory.set(key, raw)
	}
}

// The same across a reload: Firefox can drop what a page stores while it unloads, so letting go then is not enough
function tabId(): string {
	const fresh = Math.random().toString(36).slice(2)
	if (typeof window === 'undefined') return fresh
	try {
		const id = sessionStorage.getItem('tab') ?? fresh
		sessionStorage.setItem('tab', id)
		return id
	} catch {
		return fresh
	}
}
const TAB = tabId()
// A page that crashed never let go of its drafts, so typing this old is free to pick up
const ABANDONED_MS = 60_000
const written = new Set<string>()
let leaving = false

/** The stored draft, unless another open tab is still typing it. */
function readStored(key: string): StoredDraft | null {
	const raw = readRaw(key)
	if (raw === null) return null
	try {
		const stored = StoredDraft.parse(JSON.parse(raw))
		const elsewhere = stored.tab !== null && stored.tab !== TAB && Date.now() - stored.at < ABANDONED_MS
		return elsewhere ? null : stored
	} catch {
		return null
	}
}

/** Lets go of this page's drafts as it unloads, so the next one can pick them up. */
export function releaseDrafts(event: Pick<Event, 'type'>): void {
	leaving = event.type === 'pagehide'
	if (!leaving) return
	for (const key of written) {
		const stored = readStored(key)
		if (stored) writeRaw(key, { ...stored, tab: null })
	}
}
if (typeof window !== 'undefined') {
	// Capture, so it runs before a field writes its last draft on the same event
	window.addEventListener('pagehide', releaseDrafts, { capture: true })
	window.addEventListener('pageshow', releaseDrafts, { capture: true })
}

/** Each account on a shared browser has its own. */
export function readDraft(storyId: string, field: DraftField, userId: string | null): Draft | null {
	const key = draftKey(storyId, field, userId)
	const stored = readStored(key)
	if (!stored) return null
	written.add(key)
	return { text: stored.text, base: stored.base, sent: stored.sent, leftAt: stored.leftAt }
}

export function writeDraft(storyId: string, field: DraftField, userId: string | null, draft: Draft): void {
	const key = draftKey(storyId, field, userId)
	written.add(key)
	writeRaw(key, { ...draft, tab: leaving ? null : TAB, at: Date.now() })
}

function clearKey(key: string): void {
	written.delete(key)
	if (readStored(key)) removeRaw(key)
}

export function clearDraft(storyId: string, field: DraftField, userId: string | null): void {
	clearKey(draftKey(storyId, field, userId))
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
	// The save doesn't say whose it was, but only this page's own drafts are in `written`
	for (const key of [...written].filter(k => k.endsWith(`:${save.data.storyId}:${field}`))) {
		const stored = readStored(key)
		if (stored && trimmed(field, stored.text) === trimmed(field, text)) clearKey(key)
	}
}
