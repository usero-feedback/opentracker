import { useFetcher } from 'react-router'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import type { Comment } from './types'

type CommentsResponse = { success: true; comments: Comment[] } | { success: true } | { error: string }

/** Posting a comment and closing share one fetcher per story, so the State picker and the comment box never send both. */
export function useCommentFetcher(storyId: string) {
	// Keyed, so a card that moves while a comment posts still hears the answer
	const fetcher = useFetcher<CommentsResponse>({ key: `comment-${storyId}` })
	const { state, data, formData } = fetcher
	const isRefused = state === 'loading' && data !== undefined && 'error' in data
	// Until the board has it, not only until the server has
	const isClosing = state !== 'idle' && !isRefused && formData !== undefined && formDataToJson(formData).type === 'close'
	return {
		fetcher,
		isClosing,
		isBusy: state === 'submitting' || isClosing,
		/** With a comment, or '' for none */
		close: (content: string) => void fetcher.submit(jsonToFormData({ type: 'close', storyId, content }), { method: 'POST' }),
	}
}
