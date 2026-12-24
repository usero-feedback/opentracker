import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFetcher } from 'react-router'
import { Loader2, MessageSquare } from 'lucide-react'
import { Textarea } from '~/components/ui/textarea'
import { Button } from '~/components/ui/button'
import { Markdown } from '~/components/ui/markdown'
import { startedByNames } from '~/utils/agent-presence'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { nameTooltip } from '~/utils/person-name'
import { afterSending, clearDraft, readDraft, writeDraft } from '~/utils/story-drafts'
import { useBoardPeople, useBoardViewer } from './BoardAccess'
import { HoldTyping } from './HoldTyping'
import { useKeptFocus } from './open-fields'
import { useComments } from './use-comments'
import { UserAvatar, useCurrentUserName } from './UserAvatar'
import type { Comment, StoryState } from './types'

interface CommentSectionProps {
	storyId: string
	state: StoryState
	comments?: Comment[] // Optional - if undefined, comments will be lazy-loaded
	commentCount: number // Always provided from the story's commentCount
}

type CommentsResponse = { success: true; comments: Comment[] } | { success: true } | { error: string }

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

export function CommentSection({ storyId, state: storyState, comments: initialComments, commentCount }: CommentSectionProps) {
	const { readOnly } = useBoardViewer()
	// Keyed, so a card that moves while a comment posts still hears the answer
	const fetcher = useFetcher<CommentsResponse>({ key: `comment-${storyId}` })
	const userId = useBoardPeople().me?.userId ?? null
	const [newComment, setNewComment] = useState('')
	// A refusal that moves the card, as when someone accepted the story, still shows in its new place
	const [error, setError] = useState<string | null>(() => (fetcher.data && 'error' in fetcher.data ? fetcher.data.error : null))
	const [isCollapsed, setIsCollapsed] = useState(false)
	const currentName = useCurrentUserName()
	const box = useRef<HTMLTextAreaElement>(null)
	useKeptFocus(`comment-${storyId}`, box, !isCollapsed)
	useEffect(() => {
		if (error !== null && document.activeElement === document.body) box.current?.focus()
	}, [])

	const write = (text: string) => {
		setNewComment(text)
		if (text.trim()) writeDraft(storyId, 'comment', userId, { text, base: '', sent: [], since: '', held: false })
		else clearDraft(storyId, 'comment', userId)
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

	const { comments, add, failed, retry } = useComments({
		storyId,
		initial: initialComments,
		count: commentCount,
		paused: isCollapsed,
	})
	// addComment answers with the full list, so a posted comment shows at once
	useEffect(() => {
		if (answer && 'comments' in answer) add(answer.comments)
	}, [answer])

	const isSubmitting = state === 'submitting'
	// Until the board has it, not only until the server has
	const isClosing = state !== 'idle' && formData !== undefined && formDataToJson(formData).type === 'close' && error === null
	const isBusy = isSubmitting || isClosing

	const handleSubmit = (e?: React.FormEvent) => {
		e?.preventDefault()
		if (!newComment.trim() || isBusy) return
		setError(null)
		posting.current = newComment.trim()
		void fetcher.submit(jsonToFormData({ type: 'addComment', storyId, content: posting.current }), { method: 'POST' })
	}

	const handleClose = () => {
		if (isBusy) return
		setError(null)
		posting.current = newComment.trim()
		void fetcher.submit(jsonToFormData({ type: 'close', storyId, content: posting.current }), { method: 'POST' })
	}

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault()
			handleSubmit()
		}
	}

	const displayCount = comments?.length ?? commentCount

	return (
		<div className='px-3 py-3 border-t border-slate-700'>
			<HoldTyping />
			{/* Section Header */}
			<button
				type='button'
				onClick={() => setIsCollapsed(!isCollapsed)}
				className='flex items-center gap-2 mb-3 w-full text-left hover:opacity-80 transition-opacity'
			>
				<span className='text-xs text-slate-400 uppercase tracking-wide'>Comments {displayCount > 0 && `(${displayCount})`}</span>
				<span className='text-xs text-slate-400'>{isCollapsed ? '▸' : '▾'}</span>
			</button>

			{!isCollapsed && (
				<>
					{/* Loading State */}
					{comments === null && failed && (
						<button
							type='button'
							onClick={retry}
							className='mb-4 rounded py-1 text-xs text-slate-400 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-400'
						>
							Not loaded. Try again
						</button>
					)}
					{comments === null && !failed && (
						<div className='py-6 text-center mb-4'>
							<Loader2 className='h-6 w-6 text-slate-500 mx-auto mb-2 animate-spin' />
							<p className='text-sm text-slate-500'>Loading comments...</p>
						</div>
					)}

					{/* Comments List */}
					{comments !== null && comments.length > 0 && (
						<div className='space-y-0 mb-4' aria-label='Comments'>
							{comments.map(comment => (
								<CommentRow key={comment.id} comment={comment} />
							))}
						</div>
					)}

					{/* Empty State */}
					{comments !== null && comments.length === 0 && (
						<div className='py-6 text-center mb-4'>
							<MessageSquare className='h-8 w-8 text-slate-500 mx-auto mb-2' />
							<p className='text-sm text-slate-500'>No comments yet</p>
							{!readOnly && <p className='text-xs text-slate-500 mt-1'>Be the first to add one</p>}
						</div>
					)}

					{/* Comment Input */}
					{!readOnly && (
						<form onSubmit={handleSubmit} className='flex gap-3'>
							<UserAvatar name={currentName} className='mt-1' />

							<div className='min-w-0 flex-1'>
								<Textarea
									ref={box}
									value={newComment}
									readOnly={isClosing}
									onChange={e => {
										write(e.target.value)
										setError(null)
									}}
									onKeyDown={handleKeyDown}
									placeholder='Write a comment... (Markdown supported)'
									className='min-h-[60px] text-sm bg-slate-700 border-field focus:border-blue-400 resize-none'
									rows={2}
									aria-label='New comment'
								/>
								{error !== null && (
									<p role='alert' className='mt-1.5 text-xs text-red-300'>
										{error}
									</p>
								)}
								{/* Apart from Comment, and at the left so its longer label moves nothing */}
								<div className='mt-2 flex items-center gap-3'>
									{storyState !== 'accepted' && storyState !== 'closed' && (
										<button
											type='button'
											// Not disabled, which would drop the focus while it waits
											aria-disabled={isBusy}
											onClick={handleClose}
											className='h-8 shrink-0 rounded-md border border-slate-600 px-3 text-xs font-medium text-slate-300 transition-colors hover:border-slate-400 hover:bg-slate-700 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-slate-300 aria-disabled:pointer-events-none aria-disabled:opacity-50 pointer-coarse:h-10'
										>
											{isClosing ? 'Closing...' : newComment.trim() ? 'Close with comment' : 'Close'}
										</button>
									)}
									<span className='ml-auto hidden text-[10px] text-slate-500 @md:inline'>Cmd+Enter to comment</span>
									<Button
										type='submit'
										size='sm'
										disabled={!newComment.trim() || isBusy}
										className='h-8 bg-blue-600 px-3 text-xs text-white hover:bg-blue-500 pointer-coarse:h-10 @max-md:ml-auto'
									>
										{isSubmitting && !isClosing ? 'Posting...' : 'Comment'}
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

function CommentRow({ comment }: { comment: Comment }) {
	const { author, authorEmail, agent, content, createdAt } = comment
	// A key named like its owner is said once. A server older than this tab sends no agent
	const names = author ? startedByNames(author, agent ?? author) : null
	return (
		<div className='flex gap-3 py-3 border-b border-slate-700/50 last:border-b-0'>
			<UserAvatar name={author} />
			<div className='flex-1 min-w-0'>
				<div className='flex items-baseline gap-2'>
					{names && (
						<span className='truncate text-xs font-medium text-slate-300' title={nameTooltip(author, authorEmail)}>
							<bdi>{names.lead}</bdi>
							{names.agent !== null && <span className='font-normal text-slate-400'> · {names.agent}</span>}
						</span>
					)}
					<span className='text-[10px] text-slate-500 shrink-0'>{formatRelativeTime(createdAt)}</span>
				</div>
				<div className='mt-1 text-sm text-slate-300 leading-relaxed'>
					<Markdown>{content}</Markdown>
				</div>
			</div>
		</div>
	)
}
