// A story open by its link, while someone else deletes it, moves it away or changes its state: a patched board must say of it what a
// fresh one does, or be loaded in full. Whatever its state, for everyone who can read the board, by number and by id
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { TrackerLoaderData } from '~/components/tracker/types'
import { driftBetween } from '~/live/board-drift'
import { mergeBoard } from '~/live/merge-board'
import { loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as changedLoader } from '~/routes/tracker.$projectId_.changed'
import { getPrisma } from '~/utils/db.server'
import { moveStory } from '~/utils/move-story.server'
import { createTrackerDb } from '~/utils/tracker-db.server'
import { sessionCookie, testContext } from './context'
import { createFarDb } from './far-db'

vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const DAY = 24 * 60 * 60 * 1000
const far = createFarDb()
const prisma = far.newClient()
const writing = testContext(far.db)
const cookies: Record<'owner' | 'member' | 'viewer', string> = { owner: '', member: '', viewer: '' }
const READERS = ['member', 'viewer', null] as const
type Reader = keyof typeof cookies | null
const actor = { userId: 'owner', keyId: null, label: 'owner' }

beforeAll(async () => {
	for (const id of ['owner', 'member', 'viewer'] as const) {
		const person = await prisma.user.create({ data: { id, email: `${id}@example.com`, password: 'x' } })
		cookies[id] = await sessionCookie(testContext(far.db), person)
	}
	for (const id of ['here', 'elsewhere'])
		await prisma.project.create({
			data: {
				id,
				name: id,
				userId: 'owner',
				isPublic: true,
				pivotalIdsFrom: null,
				// In the middle of an iteration
				createdAt: new Date(Date.now() - 31.5 * DAY),
				members: { create: (['owner', 'member', 'viewer'] as const).map(userId => ({ userId, role: userId })) },
			},
		})
})
afterAll(async () => {
	await prisma.$disconnect()
	far.close()
})

const argsFor = (path: string, who: Reader) => ({
	request: new Request(`http://localhost/tracker/here${path}`, { headers: new Headers(who ? { Cookie: cookies[who] } : {}) }),
	params: { projectId: 'here' },
	context: testContext(far.db),
})
const load = async (search: string, who: Reader): Promise<TrackerLoaderData> => (await boardLoader(argsFor(search, who))).data
const ask = (ids: readonly string[], story: string, who: Reader) =>
	changedLoader(argsFor(`/changed?${new URLSearchParams([...ids.map(id => ['id', id]), ['story', story]])}`, who))

const STATES = {
	'in the icebox': { state: 'unscheduled' },
	started: { state: 'started', iteration: 5 },
	'accepted this iteration': { state: 'accepted', iteration: 5, acceptedAt: new Date() },
	'accepted long ago': { state: 'accepted', iteration: 3, acceptedAt: new Date(Date.now() - 20 * DAY) },
	closed: { state: 'closed' },
} as const
let number = 0
async function newStory(state: keyof typeof STATES, blockerId?: string) {
	number++
	const id = `story-${number}`
	await prisma.story.create({
		data: {
			id,
			projectId: 'here',
			number,
			title: id,
			description: `Words of ${id}`,
			type: 'feature',
			position: number,
			...STATES[state],
		},
	})
	if (blockerId) await prisma.storyBlocker.create({ data: { projectId: 'here', storyId: id, blockerId } })
	return { id, number }
}

/** What the write names, as its request would tell the boards. */
async function namedBy(write: (context: AppLoadContext) => Promise<unknown>) {
	writing.liveChanges.clear()
	await write(writing)
	return writing.liveChanges.get('here') ?? new Set<string>()
}

const db = (context: AppLoadContext) => createTrackerDb(getPrisma({ context }), 'here', { actor })
const CHANGES: Record<string, (context: AppLoadContext, id: string, blockerId: string) => Promise<unknown>> = {
	deleted: (context, id) => db(context).deleteStory(id),
	'moved to another project': (context, id) => moveStory(getPrisma({ context }), id, 'here', 'elsewhere', actor),
	closed: (context, id) => db(context).closeStory(id),
	reopened: (context, id) => db(context).reopenStory(id),
	accepted: (context, id) => db(context).acceptStory(id),
	'taken into the icebox': (context, id) => db(context).moveToIcebox(id),
	'commented on': (context, id) => db(context).addComment(id, 'Hi'),
	'left waiting for a story that is deleted': (context, _, blockerId) => db(context).deleteStory(blockerId),
	'left waiting for a story that is closed': (context, _, blockerId) => db(context).closeStory(blockerId),
}

/** All a board says, but for what a patched one leaves to others: the epics' progress, and the text its card asks for. */
const said = ({ epics: _, lastChange: __, openDescription, ...board }: TrackerLoaderData, text = true) => ({
	...board,
	openDescription: text ? openDescription : null,
})

describe.each(Object.keys(STATES) as Array<keyof typeof STATES>)('an open story that is %s', state => {
	it.each(Object.keys(CHANGES))('and is then %s', async change => {
		const blocker = await newStory('started')
		const story = await newStory(state, blocker.id)
		const opened = [story.id, String(story.number)].flatMap(link => READERS.map(who => ({ link, who })))
		const before = await Promise.all(opened.map(({ link, who }) => load(`?story=${link}`, who)))
		// Every one of them has it open, or nothing below says much
		for (const board of before) expect(board.linkedNumber).toBe(story.number)

		const named = await namedBy(context => CHANGES[change](context, story.id, blocker.id))
		// Then every board loads in full
		if (named === 'everything') return
		for (const [i, { link, who }] of opened.entries()) {
			const at = `?story=${link} for ${who ?? 'a visitor'}, told of ${[...named].join(', ') || 'nothing'}`
			const merged = mergeBoard(before[i], await ask([...named], link, who), `?story=${link}`)
			const fresh = await load(`?story=${link}`, who)
			const reported = (board: TrackerLoaderData) =>
				driftBetween({ ...board, lastChange: fresh.lastChange }, fresh, `?story=${link}`)
			if (merged) expect(reported(merged), at).toBeNull()
			// Should a board ever keep it, the page finds out at its next full load
			if (fresh.missingStory) expect(reported(before[i]), at).toMatchObject({ extra: 1 })
			// A full load is always right, but not needed for these
			if (/commented|left waiting/.test(change)) expect(merged, at).not.toBeNull()
			if (merged) expect(said(merged, merged.openDescription !== null), at).toEqual(said(fresh, merged.openDescription !== null))
		}
	})
})

describe('an open story its reader may no longer see', () => {
	it.each(READERS)('is on no patched board, for %s', async who => {
		const story = await newStory('closed')
		const before = await load(`?story=${story.id}`, who)
		await prisma.project.update({ where: { id: 'here' }, data: { isPublic: false } })
		if (who) await prisma.projectMember.deleteMany({ where: { projectId: 'here', userId: who } })
		try {
			// Refused, so the page loads in full and meets the refusal itself
			await expect(ask([story.id], story.id, who)).rejects.toMatchObject({ status: 404 })
			await prisma.project.update({ where: { id: 'here' }, data: { isPublic: true } })
			// Off the team but on a public board, they are a visitor now
			const merged = mergeBoard(before, await ask([story.id], story.id, who), `?story=${story.id}`)
			if (who) expect(merged).toBeNull()
		} finally {
			await prisma.project.update({ where: { id: 'here' }, data: { isPublic: true } })
			if (who) await prisma.projectMember.create({ data: { projectId: 'here', userId: who, role: who } })
		}
	})
})
