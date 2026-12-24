import { useEffect, useMemo, useRef, useState } from 'react'
import { useFetcher, useParams } from 'react-router'
import { reconnectDelay } from '~/live/messages'
import type { CommentsData } from '~/routes/tracker.$projectId_.comments'
import type { SentComment } from './sent-comments'
import type { Comment } from './types'

/** Every comment from either list, oldest first: a load that started before a new comment can land after it. */
export function mergeComments(shown: readonly Comment[], loaded: readonly Comment[]): Comment[] {
	const ids = new Set(loaded.map(c => c.id))
	const merged = [...loaded, ...shown.filter(c => !ids.has(c.id))]
	return merged.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
}

/** With those posted here: a saved one in its place, one still on its way last, and none twice. */
export function withSent(loaded: readonly Comment[], sent: readonly SentComment[]): Comment[] {
	const inState = (state: SentComment['state']) => sent.filter(c => c.state === state).map(c => c.comment)
	const saved = mergeComments(inState('saved'), loaded)
	return [...saved, ...inState('sending').filter(c => !saved.some(s => s.id === c.id))]
}

/** The open story's comments, loaded when its card opens and again whenever the live board counts more. */
export function useComments({
	storyId,
	initial,
	sent,
	count,
	paused,
}: {
	storyId: string
	initial: Comment[] | undefined
	/** Posted here, saved or not */
	sent: readonly SentComment[]
	/** How many the board says there are */
	count: number
	paused: boolean
}) {
	const { projectId } = useParams()
	const fetcher = useFetcher<CommentsData>()
	const [loaded, setComments] = useState<Comment[] | null>(initial ?? null)
	const comments = useMemo(
		() =>
			loaded &&
			withSent(
				loaded,
				sent.filter(c => c.state === 'saved'),
			),
		[loaded, sent],
	)
	const add = (more: readonly Comment[]) => setComments(shown => mergeComments(shown ?? [], more))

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

	const failures = useRef(0)
	const failed = data !== undefined && 'error' in data
	useEffect(() => {
		if (!data || !('comments' in data)) return
		failures.current = 0
		add(data.comments)
	}, [data])
	// A refresh that failed tries again by itself, less and less often and only while on screen; the first load offers to
	useEffect(() => {
		if (!failed || paused || comments === null) return
		let timer: ReturnType<typeof setTimeout> | undefined
		const wait = reconnectDelay(failures.current++)
		const schedule = () => {
			clearTimeout(timer)
			if (!document.hidden) timer = setTimeout(() => void load.current(`${url}&refresh`), wait)
		}
		schedule()
		document.addEventListener('visibilitychange', schedule)
		return () => {
			clearTimeout(timer)
			document.removeEventListener('visibilitychange', schedule)
		}
	}, [failed, data, paused, comments === null, url])

	return {
		/** What the server has said so far; null until it answers */
		comments,
		add,
		failed: failed && state === 'idle' && comments === null,
		retry: () => void load.current(url),
		/** Asks again what was saved */
		refresh: () => void load.current(`${url}&refresh`),
	}
}
