import { useEffect, useRef, useState } from 'react'
import { useFetcher, useSubmit } from 'react-router'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { fieldUpdate, savedValue, type EditableField } from './story-update'
import type { Story } from './types'

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

const SAVED_FOR_MS = 1800

export const fieldFetcherKey = (storyId: string, field: EditableField) => `field-${storyId}-${field}`

export interface AutosaveField {
	/** What the control shows: the edit in progress, else the value being saved, else the saved value. */
	value: string
	editing: boolean
	status: SaveStatus
	error: string | null
	/** Remembers the value editing starts from; call on focus. */
	begin: () => void
	change: (value: string) => void
	/** Saves the edit if it changed anything; pass a value to save it in one step (selects, clear buttons). */
	commit: (value?: string) => void
	/** Back to the saved value (Esc). */
	revert: () => void
}

function actionError(data: unknown): string | null {
	if (typeof data !== 'object' || data === null || !('error' in data)) return null
	return typeof data.error === 'string' ? data.error : 'Not saved'
}

/** One field of the open story that saves on its own fetcher, so fields never wait on or overwrite each other. */
export function useAutosaveField(story: Story, field: EditableField): AutosaveField {
	const key = fieldFetcherKey(story.id, field)
	const fetcher = useFetcher({ key })
	const submit = useSubmit()
	const saved = savedValue(field, story)
	const [draft, setDraft] = useState<string | null>(null)
	const [status, setStatus] = useState<SaveStatus>('idle')
	const [error, setError] = useState<string | null>(null)
	// The value the field had when editing began; the edit is diffed against it, never against live updates
	const baseline = useRef<string | null>(null)
	const submitted = useRef<string | null>(null)

	const inFlight = fetcher.state !== 'idle'
	const pendingRaw = inFlight && fetcher.formData ? formDataToJson(fetcher.formData)[field] : undefined
	const pending = typeof pendingRaw === 'string' ? (field === 'points' && pendingRaw === '' ? 'unestimated' : pendingRaw) : null
	const value = draft ?? pending ?? saved

	// Kept in step on every write, so a blur in the same tick as Esc or Enter sees the latest edit
	const draftRef = useRef<string | null>(null)
	const setEdit = (next: string | null) => {
		draftRef.current = next
		setDraft(next)
	}
	const wasInFlight = useRef(false)
	const result: unknown = fetcher.data
	useEffect(() => {
		if (inFlight) {
			wasInFlight.current = true
			return
		}
		if (!wasInFlight.current) return
		wasInFlight.current = false
		const failed = actionError(result)
		if (failed !== null) {
			// The edit stays in the field, so nothing typed is lost
			submitted.current = null
			setStatus('error')
			setError(failed)
			return
		}
		// Typing that went on during the save stays an edit of its own
		if (draftRef.current === submitted.current) {
			setEdit(null)
			baseline.current = null
		} else baseline.current = submitted.current
		submitted.current = null
		setStatus('saved')
		setError(null)
		const timer = setTimeout(() => setStatus(current => (current === 'saved' ? 'idle' : current)), SAVED_FOR_MS)
		return () => clearTimeout(timer)
	}, [inFlight, result])

	const begin = () => {
		if (baseline.current === null) baseline.current = value
	}

	const commit = (next?: string) => {
		const edit = next ?? draftRef.current
		if (edit === null) {
			baseline.current = null
			return
		}
		// Enter then blur: the first already sent it
		if (edit === submitted.current) return
		begin()
		const update = fieldUpdate(field, edit, baseline.current ?? saved)
		if (!update) {
			setEdit(null)
			baseline.current = null
			if (status === 'error') setStatus('idle')
			return
		}
		setEdit(edit)
		submitted.current = edit
		setStatus('saving')
		submit(jsonToFormData({ type: 'update', storyId: story.id, ...update }), {
			method: 'POST',
			navigate: false,
			fetcherKey: key,
		})
	}

	return {
		value,
		editing: draft !== null,
		status: inFlight ? 'saving' : status,
		error,
		begin,
		change: next => {
			begin()
			setEdit(next)
			if (status === 'error') setStatus('idle')
		},
		commit,
		revert: () => {
			setEdit(null)
			baseline.current = null
			setStatus('idle')
			setError(null)
		},
	}
}
