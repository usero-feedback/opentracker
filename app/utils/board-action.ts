import { data } from 'react-router'
import { toast } from '~/hooks/use-toast'
import { formDataToJson } from './deserialise'
import { clearSavedDraft } from './story-drafts'

function errorMessage(result: unknown): string | null {
	if (typeof result !== 'object' || result === null || !('error' in result)) return null
	return typeof result.error === 'string' ? result.error : null
}

/** The server never answered, so there is nothing new to load. */
export function isUnsent(result: unknown): boolean {
	return typeof result === 'object' && result !== null && 'unsent' in result
}

const showError = (description: string) => toast({ title: 'Error', description, variant: 'destructive' })

type AnswerListener = (sent: unknown, answer: unknown) => void
const listeners = new Set<AnswerListener>()

/**
 * Hears every save the server took, before the board reloads. The router's fetchers pass through that moment too, but on a slow
 * computer React can skip drawing it.
 */
export function onBoardAnswer(listener: AnswerListener): () => void {
	listeners.add(listener)
	return () => void listeners.delete(listener)
}

type DoubtListener = (sent: unknown) => void
const doubters = new Set<DoubtListener>()

/** Hears of a save that may or may not have landed: cancelled by a newer one, unanswered, or failed halfway. */
export function onBoardDoubt(listener: DoubtListener): () => void {
	doubters.add(listener)
	return () => void doubters.delete(listener)
}

const isUnsure = (result: unknown) =>
	typeof result === 'object' && result !== null && 'unsure' in result && result.unsure === true

let running = 0
const waiting = new Set<() => void>()

/** Counts a save that waits its turn as on its way, until the returned function is called. */
export function holdSaves(): () => void {
	running++
	let isHeld = true
	return () => {
		if (isHeld) saveEnded()
		isHeld = false
	}
}

/** Once no save is on its way and every listener has heard the last answer. */
export function savesSettled(): Promise<void> {
	return running === 0 ? Promise.resolve() : new Promise(resolve => waiting.add(resolve))
}

function saveEnded() {
	running--
	if (running > 0) return
	for (const resolve of waiting) resolve()
	waiting.clear()
}

/** Runs a board action from the browser and toasts its failure, once, whichever component sent it. */
export async function runBoardAction(request: Request, serverAction: () => Promise<unknown>) {
	// Read now, as a newer save can cancel this one at any moment
	const sent = request.clone().formData().then(formDataToJson)
	const known = sent.catch(() => null)
	const doubt = async () => {
		const json = await known
		for (const listener of doubters) listener(json)
	}
	running++
	try {
		const result = await serverAction()
		const error = errorMessage(result)
		if (error === null) {
			const json = await sent
			clearSavedDraft(json)
			for (const listener of listeners) listener(json, result)
			return result
		}
		if (isUnsure(result)) await doubt()
		showError(error)
		// React Router skips the reload after a 4xx, which would leave a stale board behind a refused change
		return data(result, { status: 200 })
	} catch (error) {
		// A redirect, or a fetcher that was replaced or unmounted
		if (error instanceof Response) throw error
		await doubt()
		if (request.signal.aborted) throw error
		showError('Not saved')
		return data({ error: 'Not saved', unsent: true }, { status: 503 })
	} finally {
		saveEnded()
	}
}
