import { useFetcher } from 'react-router'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { useBoardPeople } from './BoardAccess'
import { useIsPosting } from './sent-comments'
import type { Comment } from './types'

type CommentsResponse = { success: true; comments: Comment[] } | { success: true } | { error: string }

/** Closing a story, from the State picker or the comment box: one fetcher per story, so they never send both. */
export function useCommentFetcher(storyId: string) {
	// Keyed, so a card that moves while it closes still hears the answer
	const fetcher = useFetcher<CommentsResponse>({ key: `comment-${storyId}` })
	const { state, data, formData } = fetcher
	const isPosting = useIsPosting(storyId)
	const author = useBoardPeople().me?.userId ?? undefined
	const isRefused = state === 'loading' && data !== undefined && 'error' in data
	// Until the board has it, not only until the server has
	const isClosing = state !== 'idle' && !isRefused && formData !== undefined && formDataToJson(formData).type === 'close'
	return {
		fetcher,
		isClosing,
		/** Closing waits for a comment still on its way, so the close comes after it */
		isBusy: state === 'submitting' || isClosing || isPosting,
		/** With what is in the comment box, as text and as the comments it is, or '' for nothing */
		close: (content: string, comments: { id: string; content: string }[] = []) =>
			void fetcher.submit(jsonToFormData({ type: 'close', storyId, content, comments, author }), { method: 'POST' }),
	}
}
