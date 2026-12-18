import { useEffect, useRef, useState } from 'react'
import { useFetcher, useParams } from 'react-router'
import type { CommentsData } from '~/routes/tracker.$projectId_.comments'
import type { Comment } from './types'

const RETRY_MS = 5_000

/** Every comment from either list, oldest first: a load that started before a new comment can land after it. */
export function mergeComments(shown: readonly Comment[], loaded: readonly Comment[]): Comment[] {
	const ids = new Set(loaded.map(c => c.id))
	const merged = [...loaded, ...shown.filter(c => !ids.has(c.id))]
	return merged.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
}

/** The open story's comments, loaded when its card opens and again whenever the live board counts more. */
export function useComments({
	storyId,
	initial,
	count,
	paused,
}: {
	storyId: string
	initial: Comment[] | undefined
	/** How many the board says there are */
	count: number
	paused: boolean
}) {
	const { projectId } = useParams()
	const fetcher = useFetcher<CommentsData>()
	const [comments, setComments] = useState<Comment[] | null>(initial ?? null)
	const add = (loaded: readonly Comment[]) => setComments(shown => mergeComments(shown ?? [], loaded))

	const url = `/tracker/${projectId}/comments?story=${encodeURIComponent(storyId)}`
	const { state, data } = fetcher
	const load = useRef(fetcher.load)
	load.current = fetcher.load
	// The count the last load was for, so a count that never matches can't load forever
	const askedFor = useRef<number | null>(null)
	useEffect(() => {
		if (paused || state !== 'idle' || askedFor.current === count) return
		if (comments !== null && count <= comments.length) return
		askedFor.current = count
		void load.current(comments === null ? url : `${url}&refresh`)
	}, [paused, state, comments, count, url])

	const failed = data !== undefined && 'error' in data
	useEffect(() => {
		if (data && 'comments' in data) add(data.comments)
	}, [data])
	// A refresh that failed tries again by itself; the first load offers to
	useEffect(() => {
		if (!failed || comments === null) return
		const timer = setTimeout(() => void load.current(`${url}&refresh`), RETRY_MS)
		return () => clearTimeout(timer)
	}, [failed, data, comments === null, url])

	return {
		comments,
		add,
		failed: failed && state === 'idle' && comments === null,
		retry: () => void load.current(url),
	}
}
