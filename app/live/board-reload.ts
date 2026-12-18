import { isUnsent } from '~/utils/board-action'
import { isReadSubmission } from '~/utils/board-access'

type LoadState = 'idle' | 'loading' | 'submitting'

export interface FetcherLike {
	state: LoadState
	formMethod?: string
	formData?: FormData
	data?: unknown
}

/** A save on its way or reloading the board after; fetcher.load and read intents like getComments are neither. */
export function isWriteInFlight(fetcher: FetcherLike): boolean {
	if (fetcher.state === 'idle' || fetcher.formMethod === undefined || fetcher.formMethod === 'GET') return false
	return !isReadSubmission(fetcher.formData)
}

/** loading: the board's own data is being fetched. busy: a live reload should wait. */
export function boardActivity(router: {
	navigation: LoadState
	revalidation: 'idle' | 'loading'
	fetchers: readonly FetcherLike[]
}): { loading: boolean; busy: boolean } {
	const writes = router.fetchers.filter(isWriteInFlight)
	const loading =
		router.navigation === 'loading' ||
		router.revalidation === 'loading' ||
		writes.some(f => f.state === 'loading' && !isUnsent(f.data))
	return { loading, busy: loading || router.navigation !== 'idle' || writes.length > 0 }
}

/** Whether the board owes itself a reload: a change no load has covered, or a load that was cancelled. */
export class PendingReload {
	pending = false
	private dataBefore: unknown = undefined

	changed(): void {
		this.pending = true
	}

	/** A load that starts after the change already fetches it, so the sender's own echo costs nothing. */
	loadStarted(data: unknown): void {
		this.pending = false
		this.dataBefore = data
	}

	/** React Router drops a save's reload when a later fetcher lands first; the loader data is then the same object. */
	loadEnded(data: unknown): void {
		if (data === this.dataBefore) this.pending = true
		this.dataBefore = undefined
	}

	reloading(): void {
		this.pending = false
	}
}
