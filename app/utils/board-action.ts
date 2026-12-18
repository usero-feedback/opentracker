import { data } from 'react-router'
import { toast } from '~/hooks/use-toast'
import { isReadSubmission } from '~/utils/board-access'

function errorMessage(result: unknown): string | null {
	if (typeof result !== 'object' || result === null || !('error' in result)) return null
	return typeof result.error === 'string' ? result.error : null
}

/** The server never answered, so there is nothing new to load. */
export function isUnsent(result: unknown): boolean {
	return typeof result === 'object' && result !== null && 'unsent' in result
}

const showError = (description: string) => toast({ title: 'Error', description, variant: 'destructive' })

/** Runs a board action from the browser and toasts its failure, once, whichever component sent it. */
export async function runBoardAction(request: Request, serverAction: () => Promise<unknown>) {
	// The action reads the body, so keep a copy for the intent
	const sent = request.clone()
	try {
		const result = await serverAction()
		const error = errorMessage(result)
		if (error === null) return result
		showError(error)
		// React Router skips the reload after a 4xx, which would leave a stale board behind a refused change
		return data(result, { status: 200 })
	} catch (error) {
		// A redirect, or a fetcher that was replaced or unmounted
		if (error instanceof Response || request.signal.aborted) throw error
		const message = isReadSubmission(await sent.formData()) ? 'Something went wrong' : 'Not saved'
		showError(message)
		return data({ error: message, unsent: true }, { status: 503 })
	}
}
