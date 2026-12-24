import { z } from 'zod'
import { keepTheirTicks } from './tasks'

// 'note' is a blocked note being changed, 'blocker' what is typed to add one or to find a story
// 'post:' and an id is a comment on its way; held once its text is back in the comment box
export type DraftField = 'title' | 'description' | 'comment' | 'note' | 'blocker' | `post:${string}`

// Text typed into a story that the server has not confirmed yet
const DraftSchema = z.object({
	text: z.string(),
	// The saved value the typing started from
	base: z.string(),
	// Earlier versions already sent; any of them may have been saved without us hearing back
	sent: z.array(z.string()),
	// The story's updatedAt while the typing was known to be up to date
	since: z.string(),
	// The story changed while the draft was closed: only the person decides what happens to it
	held: z.boolean(),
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

const isUndone = (field: DraftField, draft: Draft) => trimmed(field, draft.text) === trimmed(field, draft.base)
const isTheirs = (field: DraftField, draft: Draft, saved: string) =>
	savedVersion(field, [draft.text, draft.base, ...draft.sent], saved) === undefined

/** Someone else changed the saved text since the typing started, so saving the draft would overwrite them. */
export const isOvertaken = (field: DraftField, draft: Draft, saved: string): boolean =>
	!isUndone(field, draft) && isTheirs(field, draft, saved)

/** An undo of text someone else has since replaced: theirs stands, and nothing typed is lost. */
export const isMoot = (field: DraftField, draft: Draft, saved: string): boolean =>
	isUndone(field, draft) && isTheirs(field, draft, saved)

/** What to do with a draft when its story opens again. */
export function onReopen(field: DraftField, draft: Draft, saved: string, updatedAt: string): 'clear' | 'resume' | 'ask' {
	if (trimmed(field, draft.text) === trimmed(field, saved)) return 'clear'
	if (!draft.held && isMoot(field, draft, saved)) return 'clear'
	// Any change since may be our own save undone, or a save that never arrived; nothing here can tell
	return !draft.held && draft.since === updatedAt ? 'resume' : 'ask'
}

/** What is left in the comment box once `sent` has been posted: anything typed after it. */
export function afterSending(box: string, sent: string): string {
	const rest = box.trimStart()
	return rest.startsWith(sent) ? rest.slice(sent.length).trimStart() : box
}

/** The comment box without a comment that came back to it; run together with other text it is no longer that comment. */
export function withoutPost(box: string, post: string): string {
	for (let at = box.indexOf(post); at >= 0; at = box.indexOf(post, at + 1)) {
		const before = box.slice(0, at)
		const after = box.slice(at + post.length)
		if (!/(^|\n)[^\S\n]*$/.test(before) || !/^[^\S\n]*(\n|$)/.test(after)) continue
		return [before.trimEnd(), after.trimStart()].filter(text => text !== '').join('\n\n')
	}
	return box
}

/** The comment box as the comments to send: those that came back to it, under the ids they had, then the rest. */
export function commentsIn(box: string, back: readonly { id: string; text: string }[]): { id: string; content: string }[] {
	let rest = box.trim()
	const comments: { id: string; content: string; at: number }[] = []
	for (const { id, text } of back) {
		const without = withoutPost(rest, text)
		if (without === rest) continue
		comments.push({ id, content: text, at: box.indexOf(text) })
		rest = without.trim()
	}
	const inOrder = comments.sort((a, b) => a.at - b.at).map(({ id, content }) => ({ id, content }))
	return rest === '' ? inOrder : [...inOrder, { id: crypto.randomUUID(), content: rest }]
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

function storedKeys(): string[] {
	try {
		const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '')
		return [...new Set([...memory.keys(), ...stored])]
	} catch {
		return [...memory.keys()]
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
let lastAt = 0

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
	return DraftSchema.parse(stored)
}

export function writeDraft(storyId: string, field: DraftField, userId: string | null, draft: Draft): void {
	const key = draftKey(storyId, field, userId)
	written.add(key)
	// Never the same twice, so comments sent together stay in order
	lastAt = Math.max(Date.now(), lastAt + 1)
	writeRaw(key, { ...draft, tab: leaving ? null : TAB, at: lastAt })
}

function clearKey(key: string): void {
	written.delete(key)
	if (readStored(key)) removeRaw(key)
}

export function clearDraft(storyId: string, field: DraftField, userId: string | null): void {
	clearKey(draftKey(storyId, field, userId))
}

/** Comments sent from here that the server never confirmed, oldest first. */
export function readPosts(storyId: string, userId: string | null): { id: string; text: string; held: boolean }[] {
	const prefix = draftKey(storyId, 'post:', userId)
	return storedKeys()
		.filter(key => key.startsWith(prefix))
		.flatMap(key => {
			const stored = readStored(key)
			if (!stored) return []
			written.add(key)
			return [{ id: key.slice(prefix.length), text: stored.text, held: stored.held, at: stored.at }]
		})
		.sort((a, b) => a.at - b.at)
}

const DraftSave = z.union([
	z.object({ type: z.literal('update'), storyId: z.string(), title: z.string() }),
	z.object({ type: z.literal('update'), storyId: z.string(), description: z.string() }),
	z.object({
		type: z.literal('close'),
		storyId: z.string(),
		content: z.string(),
		comments: z.array(z.object({ id: z.string() })).optional(),
	}),
	z.object({ type: z.literal('setBlocked'), storyId: z.string(), reason: z.string().nullable() }),
])

/** Forgets the draft a board save carried, unless more was typed since. Works after its card has gone. */
export function clearSavedDraft(payload: unknown): void {
	const save = DraftSave.safeParse(payload)
	if (!save.success) return
	if ('comments' in save.data) {
		for (const { id } of save.data.comments ?? []) {
			for (const key of [...written].filter(k => k.endsWith(`:${save.data.storyId}:post:${id}`))) clearKey(key)
		}
	}
	const [fields, text]: [DraftField[], string] =
		'content' in save.data
			? [['comment'], save.data.content]
			: 'reason' in save.data
				? [['note', 'blocker'], save.data.reason ?? '']
				: 'title' in save.data
					? [['title'], save.data.title]
					: [['description'], save.data.description]
	// The save doesn't say whose it was, but only this page's own drafts are in `written`
	for (const field of fields) {
		for (const key of [...written].filter(k => k.endsWith(`:${save.data.storyId}:${field}`))) {
			const stored = readStored(key)
			if (stored && trimmed(field, stored.text) === trimmed(field, text)) clearKey(key)
		}
	}
}
