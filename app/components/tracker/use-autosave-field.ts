import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFetcher, useParams, useSubmit } from 'react-router'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { clearDraft, isMoot, isOvertaken, markSent, onReopen, readDraft, writeDraft, type Draft } from '~/utils/story-drafts'
import { useBoardPeople } from './BoardAccess'
import { isOpen, trackOpen, wasFocused } from './open-fields'
import { fieldUpdate, savedValue, type EditableField } from './story-update'
import type { DescribedStory, Story } from './types'

// By field, as a card can close and open again while its save is on the way
const saves = new Map<string, Promise<void>>()
// Undos a closed card left waiting for that save; the card takes its own back if it opens again first
const undosLeft = new Map<string, Draft>()

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

const SAVED_FOR_MS = 1800
// A save sent before its card moved: whatever it answers is new here
const MOVED = Symbol('moved')

export const fieldFetcherKey = (storyId: string, field: EditableField) => `field-${storyId}-${field}`

export interface AutosaveField {
	/** What the control shows: the edit in progress, else the value being saved, else the saved value. */
	value: string
	editing: boolean
	status: SaveStatus
	error: string | null
	/** Someone else changed the saved text under this edit; it waits here until saveDraft or revert. */
	overtaken: boolean
	saved: string
	change: (value: string) => void
	/** Saves the edit if it changed anything; pass a value to save it in one step (selects, clear buttons). */
	commit: (value?: string) => void
	/** Saves the edit over whatever is there now. */
	saveDraft: () => void
	/** Back to the saved value (Esc). */
	revert: () => void
}

function actionError(data: unknown): string | null {
	if (typeof data !== 'object' || data === null || !('error' in data)) return null
	return typeof data.error === 'string' ? data.error : 'Not saved'
}

const draftField = (field: EditableField) => (field === 'title' || field === 'description' ? field : null)

/** One field of the open story that saves on its own fetcher, so fields never wait on or overwrite each other. */
export function useAutosaveField(story: DescribedStory, field: 'description'): AutosaveField
export function useAutosaveField(story: Story, field: Exclude<EditableField, 'description'>): AutosaveField
export function useAutosaveField(story: Story | DescribedStory, field: EditableField): AutosaveField {
	const key = fieldFetcherKey(story.id, field)
	const fetcher = useFetcher({ key })
	const submit = useSubmit()
	const { projectId } = useParams()
	const userId = useBoardPeople().me?.userId ?? null
	const drafted = draftField(field)
	const saved = savedValue(field, story)
	const updatedAt = story.updatedAt.toISOString()
	const [edit, setEditState] = useState<Draft | null>(null)
	const [status, setStatus] = useState<SaveStatus>('idle')
	const [error, setError] = useState<string | null>(null)
	// A save that landed before the board reloaded, so the old value never flashes back
	const [landed, setLanded] = useState<string | null>(null)
	// `before` is the fetcher's last answer when it was sent, so only a new one counts
	const sending = useRef<{ text: string; over: string; before: unknown } | null>(null)
	// An undo left in the field waits for the save it undoes, which could otherwise land last
	const undoWaits = useRef(false)

	const inFlight = fetcher.state !== 'idle'
	const pendingRaw = inFlight && fetcher.formData ? formDataToJson(fetcher.formData)[field] : undefined
	const pending = typeof pendingRaw === 'string' ? (field === 'points' && pendingRaw === '' ? 'unestimated' : pendingRaw) : null
	const shown = pending ?? landed ?? saved
	const overtaken = drafted !== null && edit !== null && (edit.held || (landed === null && isOvertaken(drafted, edit, saved)))

	// Kept in step on every write, so a blur in the same tick as Esc or Enter sees the latest edit
	const editRef = useRef<Draft | null>(null)
	const setEdit = (next: Draft | null) => {
		editRef.current = next
		setEditState(next)
		if (drafted === null) return
		if (next && (next.held || next.sent.length > 0 || next.text !== next.base)) writeDraft(story.id, drafted, userId, next)
		else clearDraft(story.id, drafted, userId)
	}

	const startDraft = (text: string, base: string): Draft => ({ text, base, sent: [], since: updatedAt, held: false })

	const result: unknown = fetcher.data
	useEffect(() => {
		if (inFlight) {
			// A card that moved mid-save picks the save up here
			if (pending !== null) sending.current ??= { text: pending, over: saved, before: MOVED }
			return
		}
		const sent = sending.current
		if (!sent || sent.before === result) return
		sending.current = null
		const undone = undoWaits.current
		undoWaits.current = false
		const failed = actionError(result)
		if (failed !== null) {
			// The edit stays in the field, so nothing typed is lost
			setStatus('error')
			setError(failed)
			const kept = editRef.current
			if (undone || (kept && drafted !== null && isMoot(drafted, kept, saved))) commitRef.current()
			return
		}
		const current = editRef.current
		// Typing that went on during the save stays an edit of its own
		if (current && current.text !== sent.text) setEdit(startDraft(current.text, sent.text))
		else setEdit(null)
		if (sent.over === saved) setLanded(sent.text)
		setStatus('saved')
		setError(null)
		if (undone) commitRef.current()
		const timer = setTimeout(() => setStatus(current => (current === 'saved' ? 'idle' : current)), SAVED_FOR_MS)
		return () => clearTimeout(timer)
	}, [inFlight, result])

	// A reload brings new story objects; a failed one keeps the old
	useEffect(() => setLanded(null), [story])

	const send = (draft: Draft) => {
		// Enter then blur: the first already sent it
		if (draft.text === sending.current?.text) {
			if (undoWaits.current) setEdit(draft)
			undoWaits.current = false
			return
		}
		const update = fieldUpdate(field, draft)
		if (!update) {
			setEdit(null)
			if (status === 'error') setStatus('idle')
			return
		}
		if (sending.current && !fieldUpdate(field, { ...draft, sent: [] })) {
			undoWaits.current = true
			setEdit(draft)
			return
		}
		undoWaits.current = false
		setEdit(markSent(draft))
		sending.current = { text: draft.text, over: saved, before: result }
		setStatus('saving')
		const save = submit(jsonToFormData({ type: 'update', storyId: story.id, ...update }), {
			method: 'POST',
			// Named, because a card that is leaving saves from the next page
			action: `/tracker/${projectId}`,
			navigate: false,
			fetcherKey: key,
		})
		saves.set(key, save)
	}

	const commit = (next?: string) => {
		const current = editRef.current
		const text = next ?? current?.text
		if (text === undefined) return
		const draft = current ? { ...current, text } : startDraft(text, shown)
		if (drafted !== null && (draft.held || (landed === null && isOvertaken(drafted, draft, saved)))) setEdit(draft)
		else if (drafted !== null && landed === null && !sending.current && isMoot(drafted, draft, saved)) {
			setEdit(null)
			setStatus('idle')
			setError(null)
		} else send(draft)
	}

	const commitRef = useRef(commit)
	commitRef.current = commit

	// With the card gone, no effect sees the save land
	const leave = () => {
		commitRef.current()
		const undo = editRef.current
		if (!undoWaits.current || !undo) return
		undosLeft.set(key, undo)
		void (saves.get(key) ?? Promise.resolve()).then(() => {
			if (undosLeft.get(key) !== undo) return
			undosLeft.delete(key)
			sending.current = null
			commitRef.current()
		})
	}

	const takeBackUndo = () => {
		const undo = undosLeft.get(key)
		if (!undo) return
		undosLeft.delete(key)
		if (pending !== null) sending.current ??= { text: pending, over: saved, before: MOVED }
		setEdit(undo)
		commitRef.current()
	}

	// Before paint, so a reopened card never flashes the saved text first
	useLayoutEffect(() => {
		takeBackUndo()
		// A picked value is not stored, so its waiting undo is handed on even when the card only moved
		if (drafted === null) {
			return () => {
				if (undoWaits.current) leave()
			}
		}
		const stored = editRef.current === null ? readDraft(story.id, drafted, userId) : null
		// A card that only moved, or whose save is on its way, goes on with its edit; else ask what became of the story
		const goesOn = isOpen(key) || (stored !== null && stored.text === pending)
		const next = !stored ? null : goesOn ? 'resume' : onReopen(drafted, stored, saved, updatedAt)
		if (next === 'clear') clearDraft(story.id, drafted, userId)
		else if (stored) {
			const draft = { ...stored, held: stored.held || next === 'ask' }
			editRef.current = draft
			setEditState(draft)
			// A save already on its way carries it; otherwise send it now, unless its card only moved mid-typing
			if (pending !== null) sending.current ??= { text: pending, over: saved, before: MOVED }
			if (!wasFocused(key)) commitRef.current()
		}
		return trackOpen(key, story.id, leave)
	}, [drafted, key, story.id, userId])

	// The board caught up with the draft, as when a save sent on leaving lands after a reload
	useEffect(() => {
		if (drafted !== null && editRef.current?.text === saved && !sending.current) setEdit(null)
	}, [saved])

	// Seen live with the text it started from still in place, so the draft is up to date with this change too
	useEffect(() => {
		const current = editRef.current
		if (!current || current.held || current.sent.length > 0 || current.base !== saved) return
		if (current.since !== updatedAt) setEdit({ ...current, since: updatedAt })
	}, [updatedAt])

	// Leaving the page: the router's request would die with it, so this one is sent to outlive it
	useEffect(() => {
		if (drafted === null) return
		const onPageHide = () => {
			const draft = editRef.current
			if (!draft || draft.held || isOvertaken(drafted, draft, saved)) return
			const update = fieldUpdate(field, draft)
			if (!update) return
			const body = new URLSearchParams({ json: JSON.stringify({ type: 'update', storyId: story.id, ...update }) })
			// The draft stays until a later visit sees it saved
			fetch(`/tracker/${projectId}.data`, { method: 'POST', body, keepalive: true }).catch(() => {})
		}
		const onHidden = () => {
			if (document.visibilityState === 'hidden') commitRef.current()
		}
		window.addEventListener('pagehide', onPageHide)
		document.addEventListener('visibilitychange', onHidden)
		return () => {
			window.removeEventListener('pagehide', onPageHide)
			document.removeEventListener('visibilitychange', onHidden)
		}
	}, [drafted, field, projectId, saved, story.id])

	return {
		value: edit?.text ?? shown,
		editing: edit !== null,
		status: inFlight ? 'saving' : status,
		error,
		overtaken,
		saved,
		change: next => {
			undoWaits.current = false
			setEdit({ ...(editRef.current ?? startDraft(next, shown)), text: next })
			if (status === 'error') setStatus('idle')
		},
		commit,
		saveDraft: () => {
			if (editRef.current) send(startDraft(editRef.current.text, saved))
		},
		revert: () => {
			setEdit(null)
			setStatus('idle')
			setError(null)
		},
	}
}
