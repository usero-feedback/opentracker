import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useParams, useSubmit } from 'react-router'
import { Loader2, MessageSquare } from 'lucide-react'
import { Textarea } from '~/components/ui/textarea'
import { Button } from '~/components/ui/button'
import { Markdown } from '~/components/ui/markdown'
import { startedByNames } from '~/utils/agent-presence'
import { formDataToJson, jsonToFormData } from '~/utils/deserialise'
import { nameTooltip } from '~/utils/person-name'
import { afterSending, clearDraft, commentsIn, readDraft, readPosts, withoutPost, writeDraft } from '~/utils/story-drafts'
import { useBoardPeople, useBoardViewer } from './BoardAccess'
import { HoldTyping } from './HoldTyping'
import { useKeptFocus } from './open-fields'
import { sentComments, useCommentCount, useSentComments } from './sent-comments'
import { useCommentFetcher } from './use-comment-fetcher'
import { useComments, withSent } from './use-comments'
import { UserAvatar, useCurrentUserName } from './UserAvatar'
import type { Comment, StoryState } from './types'

interface CommentSectionProps {
	storyId: string
	storyNumber: number
	state: StoryState
	comments?: Comment[] // Optional - if undefined, comments will be lazy-loaded
	commentCount: number // Always provided from the story's commentCount
}

const LOOK_AGAIN_MS = 3000

const draftOf = (text: string, held = false) => ({ text, base: '', sent: [], since: '', held })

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

export function CommentSection({
	storyId,
	storyNumber,
	state: storyState,
	comments: initialComments,
	commentCount,
}: CommentSectionProps) {
	const { readOnly } = useBoardViewer()
	const { fetcher, isClosing, isBusy, close } = useCommentFetcher(storyId)
	const { projectId = '' } = useParams()
	const submit = useSubmit()
	const { me } = useBoardPeople()
	const userId = me?.userId ?? null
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

	// What is in the box, for effects that run before it is drawn
	const typed = useRef('')
	const write = (text: string) => {
		typed.current = text
		setNewComment(text)
		if (text.trim()) return writeDraft(storyId, 'comment', userId, draftOf(text))
		clearDraft(storyId, 'comment', userId)
		forgetHeld()
	}
	// Comments whose text is in the box again
	const heldPosts = () => readPosts(storyId, userId).filter(post => post.held)
	const forgetHeld = () => heldPosts().forEach(post => clearDraft(storyId, `post:${post.id}`, userId))
	useLayoutEffect(() => {
		typed.current = readDraft(storyId, 'comment', userId)?.text ?? ''
		setNewComment(typed.current)
	}, [storyId, userId])

	// Closing keeps the box's text until the server has it
	const posting = useRef<string | null>(null)
	const { state, data: answer, formData } = fetcher
	useEffect(() => {
		// Answered once it is past submitting; the board reloads after that
		if (state === 'submitting') {
			const content = formData ? formDataToJson(formData).content : undefined
			if (typeof content === 'string') posting.current = content
			// The State picker closes too, and what an earlier try said is over
			setError(null)
			return
		}
		const sent = posting.current
		posting.current = null
		if (sent === null) return
		if (answer && 'comments' in answer) write(afterSending(newComment, sent))
		else setError(answer && 'error' in answer ? answer.error : 'Not saved')
	}, [state, answer, formData])

	const sent = useSentComments(storyId, userId)
	const { comments, add, failed, retry, refresh } = useComments({
		storyId,
		initial: initialComments,
		sent,
		count: commentCount,
		paused: isCollapsed,
	})
	// A close answers with the full list
	useEffect(() => {
		if (answer && 'comments' in answer) add(answer.comments)
	}, [answer])

	// A comment that wasn't saved goes back in the box, above what was typed since. One whose answer was lost, or whose page went
	// first, may be saved after all: the list says, and its text leaves the box
	const cursor = useRef<{ start: number; end: number } | null>(null)
	const lookAgain = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
	useEffect(() => () => clearTimeout(lookAgain.current), [])
	useLayoutEffect(() => {
		const refused = sent.filter(c => c.state === 'failed')
		let text = typed.current
		const back: { id: string; text: string }[] = []
		const posts = readPosts(storyId, userId)
		// The browser may have dropped what was stored
		const unstored = refused.filter(c => !posts.some(post => post.id === c.comment.id))
		for (const post of [...posts, ...unstored.map(c => ({ id: c.comment.id, text: c.comment.content, held: false }))]) {
			if (sent.some(c => c.comment.id === post.id && (c.state === 'sending' || c.state === 'lost'))) continue
			if (comments?.some(c => c.id === post.id)) {
				if (post.held) text = withoutPost(text, post.text)
				clearDraft(storyId, `post:${post.id}`, userId)
			} else if (!post.held && (comments !== null || failed || refused.some(c => c.comment.id === post.id))) back.push(post)
		}
		if (back.length > 0) text = [...back.map(post => post.text), ...(text.trim() ? [text] : [])].join('\n\n')
		if (text !== typed.current) {
			const field = box.current
			const shift = text.length - typed.current.length
			if (field && typed.current && document.activeElement === field) {
				cursor.current = { start: Math.max(0, field.selectionStart + shift), end: Math.max(0, field.selectionEnd + shift) }
			}
			write(text)
			setError(null)
		}
		// Only once the box has them
		for (const post of back) writeDraft(storyId, `post:${post.id}`, userId, draftOf(post.text, true))
		const refusal = refused.find(c => back.some(post => post.id === c.comment.id))
		if (refusal) setError(refusal.error)
		sentComments.forget(refused.map(c => c.comment.id))
		// It may have been saved with only its answer lost, or be landing still from the page before
		if (back.length === 0 || comments === null) return
		refresh()
		clearTimeout(lookAgain.current)
		lookAgain.current = setTimeout(refresh, LOOK_AGAIN_MS)
	}, [sent, comments, failed, storyId, userId])
	useLayoutEffect(() => {
		if (cursor.current) box.current?.setSelectionRange(cursor.current.start, cursor.current.end)
		cursor.current = null
	}, [newComment])

	const count = useCommentCount(storyId, commentCount)
	const handleSubmit = (e?: React.FormEvent) => {
		e?.preventDefault()
		const comments = commentsIn(newComment, heldPosts())
		if (comments.length === 0 || isClosing || readOnly) return
		setError(null)
		// Lets go of those that came back, so before they are stored as sent again
		write('')
		for (const [i, { id, content }] of comments.entries()) {
			const author = { author: me?.name ?? currentName, authorEmail: me?.email ?? null, agent: null }
			const comment = { id, content, ...author, createdAt: new Date() }
			sentComments.post({ projectId, storyId, storyNumber, userId, comment, count: count + i + 1 }, json =>
				submit(jsonToFormData(json), {
					method: 'POST',
					// Its own address, since the board may have been left by the time this one's turn comes
					action: `/tracker/${projectId}`,
					navigate: false,
					fetcherKey: `post-${id}`,
				}),
			)
		}
		// The button is off now that the box is empty
		box.current?.focus()
	}

	const handleClose = () => {
		if (isBusy) return
		setError(null)
		posting.current = newComment.trim()
		const comments = commentsIn(newComment, heldPosts())
		// Under these ids from now on, so if only the answer is lost nothing saves them twice
		for (const { id, content } of comments) writeDraft(storyId, `post:${id}`, userId, draftOf(content, true))
		close(posting.current, comments)
	}

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault()
			handleSubmit()
		}
	}

	const shown = withSent(comments ?? [], sent)
	const displayCount = comments === null ? count : shown.length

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
					{shown.length > 0 && (
						<div className='space-y-0 mb-4' aria-label='Comments'>
							{shown.map(comment => (
								<CommentRow key={comment.id} comment={comment} />
							))}
						</div>
					)}

					{/* Empty State */}
					{comments !== null && shown.length === 0 && (
						<div className='py-6 text-center mb-4'>
							<MessageSquare className='h-8 w-8 text-slate-500 mx-auto mb-2' />
							<p className='text-sm text-slate-500'>No comments yet</p>
							{!readOnly && <p className='text-xs text-slate-500 mt-1'>Be the first to add one</p>}
						</div>
					)}

					{/* Comment Input. Someone made a viewer meanwhile keeps what they had typed, to copy */}
					{(!readOnly || newComment.trim()) && (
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
								{!readOnly && (
									<div className='mt-2 flex items-center gap-3'>
										{/* Apart from Comment, and at the left so its longer label moves nothing */}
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
											disabled={!newComment.trim() || isClosing}
											className='h-8 bg-blue-600 px-3 text-xs text-white hover:bg-blue-500 pointer-coarse:h-10 @max-md:ml-auto'
										>
											Comment
										</Button>
									</div>
								)}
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
