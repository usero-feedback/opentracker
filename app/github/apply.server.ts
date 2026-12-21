import type { PrismaClient } from '@prisma/client'
import type { Actor } from '~/utils/story-events.server'
import { applyStoryState } from '~/utils/story-state'
import { createTrackerDb, type StoryState } from '~/utils/tracker-db.server'
import { githubActor } from './actor'
import { oncePerRef } from './claims.server'
import { commitsComment, MAX_LISTED, pullRequestComment, pullRequestUrl, type Commit } from './comment'
import type { PullRequestEvent, Push } from './payload'
import { furthest, furthestFirst, parseMentions, pullRequestText, type Action } from './syntax'

/** Stories one delivery may touch. Each takes about 15 queries, and a Worker request may run 1000. */
export const MAX_STORIES = 40

// Only ever forward: a story in any other state stays where it is
const MOVES: Record<Exclude<Action, 'mention'>, { to: StoryState; from: readonly StoryState[] }> = {
	start: { to: 'started', from: ['unstarted'] },
	finish: { to: 'finished', from: ['unscheduled', 'unstarted', 'started', 'rejected'] },
	deliver: { to: 'delivered', from: ['unscheduled', 'unstarted', 'started', 'rejected', 'finished'] },
}

async function move(prisma: PrismaClient, projectId: string, actor: Actor, storyId: string, action: Action): Promise<void> {
	if (action === 'mention') return
	const { to, from } = MOVES[action]
	// The write checks the state again, so someone accepting it right now wins
	const db = createTrackerDb(prisma, projectId, { actor, movesFrom: from })
	const story = await db.getStoryState(storyId)
	if (story && from.includes(story.state)) await applyStoryState(db, storyId, story, to)
}

/** Runs `apply` on each of these stories that exists; one that fails doesn't stop the rest. Returns how many failed. */
async function eachStory(
	prisma: PrismaClient,
	projectId: string,
	numbers: number[],
	apply: (story: { id: string; number: number }) => Promise<void>,
): Promise<number> {
	if (numbers.length === 0) return 0
	const stories = await prisma.story.findMany({
		where: { projectId, number: { in: numbers } },
		orderBy: { number: 'asc' },
		select: { id: true, number: true },
	})
	let failed = 0
	for (const story of stories) {
		try {
			await apply(story)
		} catch (error) {
			failed++
			console.error(`GitHub delivery failed on a story (storyId=${story.id}):`, error)
		}
	}
	return failed
}

function problem(failed: number, leftOut: number): string | null {
	if (failed > 0) return `${failed} ${failed === 1 ? 'story' : 'stories'} not updated. Redeliver it from GitHub.`
	if (leftOut > 0) return `Only ${MAX_STORIES} stories updated, ${leftOut} left out.`
	return null
}

/** Whether this push's commits are new work on the default branch. */
function isRead({ ref, created, deleted, forced, repository }: Push): boolean {
	return ref === `refs/heads/${repository.default_branch}` && !created && !deleted && !forced
}

/** Moves and comments on every story a push's commits name. Returns what went wrong, for the settings page, or null. */
export async function applyPush(prisma: PrismaClient, projectId: string, push: Push): Promise<string | null> {
	if (!isRead(push)) return null
	const actor = githubActor(push.sender.login)
	const byNumber = new Map<number, Array<{ commit: Commit; action: Action }>>()
	const leftOut = new Set<number>()
	// Newest first, so a huge push drops its oldest stories
	for (const { id, message, author } of [...push.commits].reverse()) {
		for (const [number, action] of parseMentions(message)) {
			const known = byNumber.get(number)
			const entry = { commit: { id, message, author: author.name }, action }
			if (known) known.push(entry)
			else if (byNumber.size < MAX_STORIES) byNumber.set(number, [entry])
			else leftOut.add(number)
		}
	}
	const failed = await eachStory(prisma, projectId, [...byNumber.keys()], async story => {
		const named = byNumber.get(story.number) ?? []
		const kept = [...named].sort(furthestFirst).slice(0, MAX_LISTED)
		const refs = kept.map(entry => entry.commit.id)
		await oncePerRef(prisma, story.id, refs, async fresh => {
			const entries = named.filter(entry => fresh.has(entry.commit.id)).reverse()
			await move(prisma, projectId, actor, story.id, furthest(entries.map(entry => entry.action)))
			const commits = entries.map(entry => entry.commit)
			const text = commitsComment(push.repository.html_url, commits, named.length - kept.length)
			await createTrackerDb(prisma, projectId, { actor }).addComment(story.id, text)
		})
	})
	return problem(failed, leftOut.size)
}

const TEAM: ReadonlySet<string> = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

type Stage = 'opened' | 'merged'

/** When to read a pull request: ready for review, and merged. Null for everything else GitHub sends. */
function stageOf({ action, pull_request: pull, repository }: PullRequestEvent): Stage | null {
	if (action === 'closed') return pull.merged ? 'merged' : null
	if ((action !== 'opened' && action !== 'ready_for_review') || pull.draft) return null
	// Anyone can open one on a public repository, so a stranger's waits until someone here merges it
	const canPush = pull.head.repo?.id === repository.id || TEAM.has(pull.author_association)
	return canPush ? 'opened' : null
}

/** Moves every story a pull request names, on opening and on merging, with one comment and the proof link the first time. */
export async function applyPullRequest(
	prisma: PrismaClient,
	projectId: string,
	event: PullRequestEvent,
): Promise<string | null> {
	const stage = stageOf(event)
	if (!stage) return null
	const { repository, pull_request: pull, sender } = event
	const actor = githubActor(sender.login)
	const mentions = parseMentions(pullRequestText(pull.title, pull.body))
	const numbers = [...mentions.keys()]
	const linked = `pull:${repository.id}:${pull.number}`
	const merged = `${linked}:merged`
	const failed = await eachStory(prisma, projectId, numbers.slice(0, MAX_STORIES), story =>
		oncePerRef(prisma, story.id, stage === 'merged' ? [linked, merged] : [linked], async fresh => {
			await move(prisma, projectId, actor, story.id, mentions.get(story.number) ?? 'mention')
			if (!fresh.has(linked)) return
			const db = createTrackerDb(prisma, projectId, { actor })
			await db.addProof(story.id, pullRequestUrl(repository.html_url, pull.number))
			const { number, title, user } = pull
			await db.addComment(story.id, pullRequestComment(repository.html_url, { number, title, author: user.login }))
		}),
	)
	return problem(failed, Math.max(0, numbers.length - MAX_STORIES))
}
