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

type RefusalListener = (sent: unknown, error: string) => boolean
const refusalListeners = new Set<RefusalListener>()

/** Hears every save that failed, refused or never answered, and says whether it tells the person itself. */
export function onBoardRefusal(listener: RefusalListener): () => void {
	refusalListeners.add(listener)
	return () => void refusalListeners.delete(listener)
}

/** Runs a board action from the browser and toasts its failure, once, whichever component sent it. */
export async function runBoardAction(request: Request, serverAction: () => Promise<unknown>) {
	const sent = request.clone()
	const failed = async (error: string) => {
		let isTold = false
		if (refusalListeners.size > 0 && !sent.bodyUsed) {
			const json = formDataToJson(await sent.formData())
			for (const listener of refusalListeners) isTold = listener(json, error) || isTold
		}
		if (!isTold) showError(error)
	}
	try {
		const result = await serverAction()
		const error = errorMessage(result)
		if (error === null) {
			const json = formDataToJson(await sent.formData())
			clearSavedDraft(json)
			for (const listener of listeners) listener(json, result)
			return result
		}
		await failed(error)
		// React Router skips the reload after a 4xx, which would leave a stale board behind a refused change
		return data(result, { status: 200 })
	} catch (error) {
		// A redirect, or a fetcher that was replaced or unmounted
		if (error instanceof Response || request.signal.aborted) throw error
		await failed('Not saved')
		return data({ error: 'Not saved', unsent: true }, { status: 503 })
	}
}
