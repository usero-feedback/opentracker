import { useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { toast } from '~/hooks/use-toast'
import { onBoardAnswer, onBoardRefusal } from '~/utils/board-action'
import { clearDraft, writeDraft } from '~/utils/story-drafts'
import { STORY_GONE } from '~/utils/story-state'
import type { Comment } from './types'

type Json = Record<string, unknown>

interface Posted {
	projectId: string
	storyId: string
	storyNumber: number
	/** Who wrote it */
	userId: string | null
	/** As shown; the server's copy once it is saved */
	comment: Comment
	/** How many comments the story has with it, however many the board has heard of */
	count: number
}

/** A comment posted from this page. */
export interface SentComment extends Posted {
	/** Failed until the comment box takes its text back; lost when its story, and so the box, is gone */
	state: 'sending' | 'saved' | 'failed' | 'lost'
	error: string | null
}

const Sent = z.object({ type: z.literal('addComment'), id: z.string() })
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
async function hear(id: string, send: () => Promise<void>): Promise<Result> {
	const isIt = (json: unknown) => Sent.safeParse(json).data?.id === id
	const stops: Array<() => void> = []
	const result = await new Promise<Result>(resolve => {
		stops.push(
			onBoardAnswer((json, answer) => isIt(json) && resolve({ answer })),
			onBoardRefusal((json, error) => {
				if (isIt(json)) resolve({ error })
				return isIt(json)
			}),
		)
		// A redirect or a cancelled request says neither
		const unheard = () => resolve({ error: 'Not saved' })
		send().then(unheard, unheard)
	})
	for (const stop of stops) stop()
	return result
}

const LEAVE_WAIT_MS = 3000

/** Outlives the cards, so a comment still lands, or keeps its text, once its story is closed or the board is left. */
export class SentComments {
	private all: readonly SentComment[] = []
	private readonly sends = new Map<string, (json: Json) => Promise<void>>()
	private sending = new Set<string>()
	private readonly listeners = new Set<() => void>()
	private isGuarding = false

	subscribe = (listener: () => void) => {
		this.listeners.add(listener)
		return () => void this.listeners.delete(listener)
	}

	list = () => this.all

	/** At least this many comments; 0 when none were posted here. */
	countOf(storyId: string): number {
		const counted = this.all.filter(c => c.storyId === storyId && (c.state === 'sending' || c.state === 'saved'))
		return Math.max(0, ...counted.map(c => c.count))
	}

	isSending(storyId: string): boolean {
		return this.all.some(c => c.storyId === storyId && c.state === 'sending')
	}

	/** Why the last one failed, until its text is back in the box. */
	errorOf(storyId: string): string | null {
		return this.all.find(c => c.storyId === storyId && c.state === 'failed')?.error ?? null
	}

	post(posted: Posted, send: (json: Json) => Promise<void>): void {
		const { storyId, userId, comment } = posted
		writeDraft(storyId, `post:${comment.id}`, userId, { text: comment.content, base: '', sent: [], since: '', held: false })
		this.sends.set(comment.id, send)
		this.set([...this.all, { ...posted, state: 'sending', error: null }])
		void this.sendAll(storyId)
	}

	/** The box has them back, or the person has let go of them. */
	forget(ids: readonly string[]): void {
		if (this.all.some(c => ids.includes(c.comment.id))) this.set(this.all.filter(c => !ids.includes(c.comment.id)))
	}

	/** Nobody sends or sees what someone else wrote. */
	signedInAs(person: string | null): void {
		if (this.all.every(c => c.userId === person)) return
		this.sending = new Set()
		this.set(this.all.filter(c => c.userId === person))
	}

	/** Before logging out, while the session still stands: saves what is on its way and leaves none behind. False to stay. */
	async leave(): Promise<boolean> {
		const unsaved = this.all.filter(c => c.state === 'sending')
		if (unsaved.length > 0) {
			const late = new Promise<boolean>(resolve => setTimeout(() => resolve(false), LEAVE_WAIT_MS))
			const isSaved = await Promise.race([this.sendRest(), late])
			if (!isSaved && !confirm('Still saving. Leave anyway?')) return false
			for (const c of unsaved) clearDraft(c.storyId, `post:${c.comment.id}`, c.userId)
		}
		this.signedInAs(null)
		return true
	}

	// One at a time, so they are saved in the order they were written
	private async sendAll(storyId: string): Promise<void> {
		const { sending } = this
		if (sending.has(storyId)) return
		sending.add(storyId)
		const next = () => this.all.find(c => c.storyId === storyId && c.state === 'sending')
		for (let sent = next(); sent; sent = next()) {
			const { id, content } = sent.comment
			const send = this.sends.get(id) ?? (() => Promise.resolve())
			this.sends.delete(id)
			const { userId } = sent
			const result = await hear(id, () => send({ type: 'addComment', id, storyId, content, author: userId ?? undefined }))
			// Someone else is logged in now
			if (this.sending !== sending) return
			if ('error' in result) this.fail(sent, result.error)
			else this.saved(sent, Answer.safeParse(result.answer).data?.comments ?? [])
		}
		sending.delete(storyId)
	}

	private saved(sent: SentComment, comments: readonly Comment[]): void {
		const { id, content } = sent.comment
		clearDraft(sent.storyId, `post:${id}`, sent.userId)
		// An older server gives it an id of its own
		const comment = comments.find(c => c.id === id) ?? [...comments].reverse().find(c => c.content === content)
		const now = comment ? { comment, count: comments.length } : {}
		this.set(this.all.map(c => (c.comment.id === id ? { ...c, ...now, state: 'saved' } : c)))
	}

	// Those waiting behind it come back too, so the box has them in order and none is posted without the one before
	private fail({ storyId, storyNumber }: SentComment, error: string): void {
		const isIt = (c: SentComment) => c.storyId === storyId && c.state === 'sending'
		for (const c of this.all.filter(isIt)) this.sends.delete(c.comment.id)
		const state = error === STORY_GONE ? 'lost' : 'failed'
		this.set(this.all.map(c => (isIt(c) ? { ...c, state, error } : c)))
		toast({ title: 'Error', description: `Your comment on TR-${storyNumber} was not saved.`, variant: 'destructive' })
	}

	/** Everything unsaved, one request per story, each comment safe to send again. Whether all of it was saved. */
	private async sendRest(keepalive = false): Promise<boolean> {
		const stories = new Map<string, SentComment[]>()
		for (const c of this.all) {
			if (c.state === 'sending') stories.set(c.storyId, [...(stories.get(c.storyId) ?? []), c])
		}
		const answers = await Promise.all(
			[...stories].map(([storyId, unsaved]) => {
				const comments = unsaved.map(c => ({ id: c.comment.id, content: c.comment.content }))
				const { projectId, userId } = unsaved[0]
				const json = { type: 'addComment', storyId, author: userId, ...comments.at(-1), before: comments.slice(0, -1) }
				const body = new URLSearchParams({ json: JSON.stringify(json) })
				return fetch(`/tracker/${projectId}.data`, { method: 'POST', body, keepalive }).then(
					response => response.ok,
					() => false,
				)
			}),
		)
		return answers.every(Boolean)
	}

	// The router's requests die with the page, and those still waiting were never sent
	private readonly onPageHide = () => void this.sendRest(true)
	// Sent while they are asked too: WebKit can close a tab without a pagehide
	private readonly onBeforeUnload = (event: BeforeUnloadEvent) => {
		event.preventDefault()
		void this.sendRest(true)
	}

	private guard(): void {
		const isUnsaved = this.all.some(c => c.state === 'sending')
		if (typeof window === 'undefined' || isUnsaved === this.isGuarding) return
		this.isGuarding = isUnsaved
		if (isUnsaved) {
			window.addEventListener('pagehide', this.onPageHide)
			window.addEventListener('beforeunload', this.onBeforeUnload)
		} else {
			window.removeEventListener('pagehide', this.onPageHide)
			window.removeEventListener('beforeunload', this.onBeforeUnload)
		}
	}

	private set(all: readonly SentComment[]): void {
		this.all = all
		this.guard()
		for (const listener of this.listeners) listener()
	}
}

export const sentComments = new SentComments()

const NONE: readonly SentComment[] = []

function useWhere(isIt: (c: SentComment) => boolean, deps: readonly unknown[]): readonly SentComment[] {
	const all = useSyncExternalStore(sentComments.subscribe, sentComments.list, () => NONE)
	return useMemo(() => all.filter(isIt), [all, ...deps])
}

export function useSentComments(storyId: string, userId: string | null): readonly SentComment[] {
	return useWhere(c => c.storyId === storyId && c.userId === userId, [storyId, userId])
}

/** Those whose story was deleted, or moved to another project, before they were saved. */
export function useLostComments(projectId: string): readonly SentComment[] {
	return useWhere(c => c.projectId === projectId && c.state === 'lost', [projectId])
}

export function useIsPosting(storyId: string): boolean {
	return useSyncExternalStore(
		sentComments.subscribe,
		() => sentComments.isSending(storyId),
		() => false,
	)
}

/** Why a comment posted here wasn't saved, while its text waits for the story to open. */
export function useCommentError(storyId: string): string | null {
	return useSyncExternalStore(
		sentComments.subscribe,
		() => sentComments.errorOf(storyId),
		() => null,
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
