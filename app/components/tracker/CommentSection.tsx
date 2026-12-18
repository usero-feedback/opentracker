import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFetcher, useParams } from 'react-router'
import { Loader2, MessageSquare } from 'lucide-react'
import { Textarea } from '~/components/ui/textarea'
import { Button } from '~/components/ui/button'
import { Markdown } from '~/components/ui/markdown'
import type { CommentsData } from '~/routes/tracker.$projectId_.comments'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { afterSending, clearDraft, readDraft, writeDraft } from '~/utils/story-drafts'
import { useBoardPeople, useBoardViewer } from './BoardAccess'
import { useKeptFocus } from './open-fields'
import { UserAvatar, useCurrentUserName } from './UserAvatar'
import type { Comment } from './types'

interface CommentSectionProps {
	storyId: string
	comments?: Comment[] // Optional - if undefined, comments will be lazy-loaded
	commentCount: number // Always provided from the story's commentCount
}

type CommentsResponse = { success: true; comments: Comment[] } | { error: string }

function formatRelativeTime(date: Date): string {
	const now = new Date()
	const diffMs = now.getTime() - new Date(date).getTime()
	const diffMins = Math.floor(diffMs / 60000)
	const diffHours = Math.floor(diffMs / 3600000)
	const diffDays = Math.floor(diffMs / 86400000)

	if (diffMins < 1) return 'just now'
	if (diffMins < 60) return `${diffMins}m ago`
	if (diffHours < 24) return `${diffHours}h ago`
	if (diffDays < 7) return `${diffDays}d ago`

	return new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export function CommentSection({ storyId, comments: initialComments, commentCount }: CommentSectionProps) {
	const { readOnly } = useBoardViewer()
	// Keyed, so a card that moves while a comment posts still hears the answer
	const fetcher = useFetcher<CommentsResponse>({ key: `comment-${storyId}` })
	const { projectId } = useParams()
	const commentsFetcher = useFetcher<CommentsData>()
	const userId = useBoardPeople().me?.userId ?? null
	const [newComment, setNewComment] = useState('')
	const [error, setError] = useState<string | null>(null)
	const [isCollapsed, setIsCollapsed] = useState(false)
	const currentName = useCurrentUserName()
	const box = useRef<HTMLTextAreaElement>(null)
	useKeptFocus(`comment-${storyId}`, box, !isCollapsed)

	const write = (text: string) => {
		setNewComment(text)
		if (text.trim()) writeDraft(storyId, 'comment', userId, { text, base: '', sent: [] })
		else clearDraft(storyId, 'comment')
	}
	useLayoutEffect(() => {
		const draft = readDraft(storyId, 'comment', userId)
		if (draft) setNewComment(draft.text)
	}, [storyId, userId])

	// The box keeps its text until the server has it
	const posting = useRef<string | null>(null)
	const { state, data: answer, formData } = fetcher
	useEffect(() => {
		// Answered once it is past submitting; the board reloads after that
		if (state === 'submitting') {
			const content = formData ? formDataToJson(formData).content : undefined
			if (typeof content === 'string') posting.current = content
			return
		}
		const sent = posting.current
		posting.current = null
		if (sent === null) return
		if (answer && 'comments' in answer) write(afterSending(newComment, sent))
		else setError(answer && 'error' in answer ? answer.error : 'Not saved')
	}, [state, answer, formData])

	// addComment answers with the full list, so it's the freshest source once it has run
	const postedComments = fetcher.data && 'comments' in fetcher.data ? fetcher.data.comments : undefined
	const fetchedComments = commentsFetcher.data && 'comments' in commentsFetcher.data ? commentsFetcher.data.comments : undefined
	const loadedComments = postedComments ?? initialComments ?? fetchedComments
	const needsToLoadComments = !loadedComments && commentsFetcher.state === 'idle' && !commentsFetcher.data
	const isLoadingComments = needsToLoadComments || (!loadedComments && commentsFetcher.state !== 'idle')

	const comments = loadedComments ?? []

	// Lazy-load comments when section is expanded and comments haven't been loaded yet
	useEffect(() => {
		if (!isCollapsed && needsToLoadComments && projectId) {
			void commentsFetcher.load(`/tracker/${projectId}/comments?story=${encodeURIComponent(storyId)}`)
		}
	}, [isCollapsed, needsToLoadComments, projectId, storyId, commentsFetcher])

	const isSubmitting = fetcher.state !== 'idle'

	const handleSubmit = (e?: React.FormEvent) => {
		e?.preventDefault()
		if (!newComment.trim() || isSubmitting) return
		setError(null)
		posting.current = newComment.trim()
		void fetcher.submit(jsonToFormData({ type: 'addComment', storyId, content: posting.current }), { method: 'POST' })
	}

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault()
			handleSubmit()
		}
	}

	const displayCount = loadedComments ? loadedComments.length : commentCount

	return (
		<div className='px-3 py-3 border-t border-slate-700'>
			{/* Section Header */}
			<button
				type='button'
				onClick={() => setIsCollapsed(!isCollapsed)}
				className='flex items-center gap-2 mb-3 w-full text-left hover:opacity-80 transition-opacity'
			>
				<span className='text-xs text-slate-400 uppercase tracking-wide'>Comments {displayCount > 0 && `(${displayCount})`}</span>
				<span className='text-xs text-slate-500'>{isCollapsed ? '▸' : '▾'}</span>
			</button>

			{!isCollapsed && (
				<>
					{/* Loading State */}
					{isLoadingComments && (
						<div className='py-6 text-center mb-4'>
							<Loader2 className='h-6 w-6 text-slate-500 mx-auto mb-2 animate-spin' />
							<p className='text-sm text-slate-500'>Loading comments...</p>
						</div>
					)}

					{/* Comments List */}
					{!isLoadingComments && comments.length > 0 && (
						<div className='space-y-0 mb-4' aria-label='Comments'>
							{comments.map(comment => (
								<CommentRow key={comment.id} author={comment.author} time={formatRelativeTime(comment.createdAt)}>
									{comment.content}
								</CommentRow>
							))}
						</div>
					)}

					{/* Empty State */}
					{!isLoadingComments && comments.length === 0 && (
						<div className='py-6 text-center mb-4'>
							<MessageSquare className='h-8 w-8 text-slate-600 mx-auto mb-2' />
							<p className='text-sm text-slate-500'>No comments yet</p>
							{!readOnly && <p className='text-xs text-slate-600 mt-1'>Be the first to add one</p>}
						</div>
					)}

					{/* Comment Input */}
					{!readOnly && (
						<form onSubmit={handleSubmit} className='flex gap-3'>
							<UserAvatar name={currentName} className='mt-1' />

							<div className='flex-1'>
								<Textarea
									ref={box}
									value={newComment}
									onChange={e => {
										write(e.target.value)
										setError(null)
									}}
									onKeyDown={handleKeyDown}
									placeholder='Write a comment... (Markdown supported)'
									className='min-h-[60px] text-sm bg-slate-700 border-slate-700 focus:border-blue-400 resize-none'
									rows={2}
									aria-label='New comment'
								/>
								<div className='flex items-center justify-between mt-2'>
									{error === null ? (
										<span className='text-[10px] text-slate-500'>Cmd+Enter to submit</span>
									) : (
										<span role='alert' className='text-[11px] text-red-300'>
											{error}
										</span>
									)}
									<Button
										type='submit'
										size='sm'
										disabled={!newComment.trim() || isSubmitting}
										className='bg-blue-600 hover:bg-blue-500 h-7 px-3 text-xs'
									>
										{isSubmitting ? 'Posting...' : 'Comment'}
									</Button>
								</div>
							</div>
						</form>
					)}
				</>
			)}
		</div>
	)
}

function CommentRow({ author, time, children }: { author: string | null; time: string; children: string }) {
	return (
		<div className='flex gap-3 py-3 border-b border-slate-700/50 last:border-b-0'>
			<UserAvatar name={author} />
			<div className='flex-1 min-w-0'>
				<div className='flex items-baseline gap-2'>
					{author && <span className='text-xs font-medium text-slate-300 truncate'>{author}</span>}
					<span className='text-[10px] text-slate-500 shrink-0'>{time}</span>
				</div>
				<div className='mt-1 text-sm text-slate-300 leading-relaxed'>
					<Markdown>{children}</Markdown>
				</div>
			</div>
		</div>
	)
}
