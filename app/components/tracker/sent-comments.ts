import { useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { onBoardAnswer, onBoardRefusal } from '~/utils/board-action'
import { clearDraft, writeDraft } from '~/utils/story-drafts'
import type { Comment } from './types'

/** A comment posted from this page. */
export interface SentComment {
	storyId: string
	userId: string | null
	/** As shown; the server's copy once it is saved */
	comment: Comment
	/** How many comments the story has with it, however many the board has heard of */
	count: number
	/** Failed until the comment box takes its text back */
	state: 'sending' | 'saved' | 'failed'
	error: string | null
}

const Posted = z.object({ type: z.literal('addComment'), id: z.string() })
const Answer = z.object({
	comments: z.array(
		z.object({
			id: z.string(),
			content: z.string(),
			author: z.string().nullable(),
			authorEmail: z.string().nullable(),
			agent: z.string().nullable(),
			createdAt: z.date(),
		}),
	),
})

type Result = { answer: unknown } | { error: string }

/** What the server said about one comment, before the board reloads. */
async function send(id: string, submit: () => Promise<void>): Promise<Result> {
	const isIt = (json: unknown) => Posted.safeParse(json).data?.id === id
	const stops: Array<() => void> = []
	const result = await new Promise<Result>(resolve => {
		stops.push(
			onBoardAnswer((json, answer) => isIt(json) && resolve({ answer })),
			onBoardRefusal((json, error) => isIt(json) && resolve({ error })),
		)
		// A redirect or a cancelled request says neither
		const unheard = () => resolve({ error: 'Not saved' })
		submit().then(unheard, unheard)
	})
	for (const stop of stops) stop()
	return result
}

/** Outlives the cards, so a comment still lands, or keeps its text, once its story is closed or the board is left. */
export class SentComments {
	private all: readonly SentComment[] = []
	private readonly submits = new Map<string, () => Promise<void>>()
	private readonly sending = new Set<string>()
	private readonly listeners = new Set<() => void>()

	subscribe = (listener: () => void) => {
		this.listeners.add(listener)
		return () => void this.listeners.delete(listener)
	}

	list = () => this.all

	/** At least this many comments; 0 when none were posted here. */
	countOf(storyId: string): number {
		return Math.max(0, ...this.all.filter(c => c.storyId === storyId && c.state !== 'failed').map(c => c.count))
	}

	isSending(storyId: string): boolean {
		return this.all.some(c => c.storyId === storyId && c.state === 'sending')
	}

	post(sent: Pick<SentComment, 'storyId' | 'userId' | 'comment' | 'count'>, submit: () => Promise<void>): void {
		const { storyId, userId, comment } = sent
		writeDraft(storyId, `post:${comment.id}`, userId, { text: comment.content, base: '', sent: [], since: '', held: false })
		this.submits.set(comment.id, submit)
		this.set([...this.all, { ...sent, state: 'sending', error: null }])
		void this.sendAll(storyId)
	}

	/** Its text is back in the box. */
	forget(ids: readonly string[]): void {
		if (this.all.some(c => ids.includes(c.comment.id))) this.set(this.all.filter(c => !ids.includes(c.comment.id)))
	}

	// One at a time, so they are saved in the order they were written
	private async sendAll(storyId: string): Promise<void> {
		if (this.sending.has(storyId)) return
		this.sending.add(storyId)
		const next = () => this.all.find(c => c.storyId === storyId && c.state === 'sending')
		for (let sent = next(); sent; sent = next()) {
			const { id, content } = sent.comment
			const submit = this.submits.get(id) ?? (() => Promise.resolve())
			this.submits.delete(id)
			const result = await send(id, submit)
			if ('error' in result) this.fail(storyId, result.error)
			else {
				clearDraft(storyId, `post:${id}`, sent.userId)
				const comments = Answer.safeParse(result.answer).data?.comments ?? []
				// An older server gives it an id of its own
				const comment = comments.find(c => c.id === id) ?? [...comments].reverse().find(c => c.content === content)
				this.set(
					this.all.map(c =>
						c.comment.id === id
							? { ...c, state: 'saved', comment: comment ?? c.comment, count: comment ? comments.length : c.count }
							: c,
					),
				)
			}
		}
		this.sending.delete(storyId)
	}

	// Those waiting behind it come back too, so the box has them in order and none is posted without the one before
	private fail(storyId: string, error: string): void {
		for (const c of this.all) if (c.storyId === storyId && c.state === 'sending') this.submits.delete(c.comment.id)
		this.set(this.all.map(c => (c.storyId === storyId && c.state === 'sending' ? { ...c, state: 'failed', error } : c)))
	}

	private set(all: readonly SentComment[]): void {
		this.all = all
		for (const listener of this.listeners) listener()
	}
}

export const sentComments = new SentComments()

const NONE: readonly SentComment[] = []

export function useSentComments(storyId: string, userId: string | null): readonly SentComment[] {
	const all = useSyncExternalStore(sentComments.subscribe, sentComments.list, () => NONE)
	return useMemo(() => all.filter(c => c.storyId === storyId && c.userId === userId), [all, storyId, userId])
}

export function useIsPosting(storyId: string): boolean {
	return useSyncExternalStore(
		sentComments.subscribe,
		() => sentComments.isSending(storyId),
		() => false,
	)
}

/** The board's count, or more when a comment posted here isn't in it yet. */
export function useCommentCount(storyId: string, onBoard: number): number {
	const sent = useSyncExternalStore(
		sentComments.subscribe,
		() => sentComments.countOf(storyId),
		() => 0,
	)
	return Math.max(onBoard, sent)
}
