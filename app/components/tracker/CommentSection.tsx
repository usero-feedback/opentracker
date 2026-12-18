import { useState, useEffect } from 'react'
import { useFetcher, useFetchers, useNavigation } from 'react-router'
import { Loader2, MessageSquare } from 'lucide-react'
import { Textarea } from '~/components/ui/textarea'
import { Button } from '~/components/ui/button'
import { Markdown } from '~/components/ui/markdown'
import { isWriteInFlight } from '~/live/board-reload'
import { jsonToFormData } from '~/utils/deserialise'
import { useBoardViewer } from './BoardAccess'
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
	const fetcher = useFetcher<CommentsResponse>()
	const commentsFetcher = useFetcher<CommentsResponse>()
	const [newComment, setNewComment] = useState('')
	const [isCollapsed, setIsCollapsed] = useState(false)
	// Who is writing, for the composer and a comment still posting
	const currentName = useCurrentUserName()

	// addComment answers with the full list, so it's the freshest source once it has run
	const postedComments = fetcher.data && 'comments' in fetcher.data ? fetcher.data.comments : undefined
	const fetchedComments = commentsFetcher.data && 'comments' in commentsFetcher.data ? commentsFetcher.data.comments : undefined
	const loadedComments = postedComments ?? initialComments ?? fetchedComments
	const needsToLoadComments = !loadedComments && commentsFetcher.state === 'idle' && !commentsFetcher.data
	const isLoadingComments = needsToLoadComments || (!loadedComments && commentsFetcher.state !== 'idle')
	// Comments landing during a save's reload would cancel it, so they wait their turn
	const navigating = useNavigation().state !== 'idle'
	const saving = useFetchers().some(isWriteInFlight) || navigating

	const pendingContent = fetcher.state === 'submitting' ? fetcher.formData?.get('content') : null
	const comments = loadedComments ?? []

	// Lazy-load comments when section is expanded and comments haven't been loaded yet
	useEffect(() => {
		if (!isCollapsed && needsToLoadComments && !saving) {
			commentsFetcher.submit(jsonToFormData({ type: 'getComments', storyId }), { method: 'POST' })
		}
	}, [isCollapsed, needsToLoadComments, saving, storyId, commentsFetcher])

	const handleSubmit = (e?: React.FormEvent) => {
		e?.preventDefault()
		if (!newComment.trim()) return

		fetcher.submit(
			jsonToFormData({
				type: 'addComment',
				storyId,
				content: newComment.trim(),
			}),
			{ method: 'POST' },
		)

		setNewComment('')
	}

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault()
			handleSubmit()
		}
	}

	const isSubmitting = fetcher.state !== 'idle'
	const displayCount = (loadedComments ? loadedComments.length : commentCount) + (typeof pendingContent === 'string' ? 1 : 0)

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
					{!isLoadingComments && (comments.length > 0 || typeof pendingContent === 'string') && (
						<div className='space-y-0 mb-4' aria-label='Comments'>
							{comments.map(comment => (
								<CommentRow key={comment.id} author={comment.author} time={formatRelativeTime(comment.createdAt)}>
									{comment.content}
								</CommentRow>
							))}
							{typeof pendingContent === 'string' && (
								<CommentRow author={currentName} time='posting' pending>
									{pendingContent}
								</CommentRow>
							)}
						</div>
					)}

					{/* Empty State */}
					{!isLoadingComments && comments.length === 0 && typeof pendingContent !== 'string' && (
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
									value={newComment}
									onChange={e => setNewComment(e.target.value)}
									onKeyDown={handleKeyDown}
									placeholder='Write a comment... (Markdown supported)'
									className='min-h-[60px] text-sm bg-slate-700 border-slate-700 focus:border-blue-400 resize-none'
									rows={2}
									aria-label='New comment'
								/>
								<div className='flex items-center justify-between mt-2'>
									<span className='text-[10px] text-slate-500'>Cmd+Enter to submit</span>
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

function CommentRow({
	author,
	time,
	pending,
	children,
}: {
	author: string | null
	time: string
	pending?: boolean
	children: string
}) {
	return (
		<div className={`flex gap-3 py-3 border-b border-slate-700/50 last:border-b-0 ${pending ? 'opacity-60' : ''}`}>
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
