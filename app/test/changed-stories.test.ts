// /changed answers for a few stories what the board says of them, to whoever may see the board and nobody else
import type { PrismaClient } from '@prisma/client'
import type { AppLoadContext } from 'react-router'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BoardChanges, Story, TrackerLoaderData } from '~/components/tracker/types'
import { mergeBoard } from '~/live/merge-board'
import { MAX_NAMED_STORIES } from '~/live/messages'
import { servesPatches } from '~/live/patching'
import { loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader } from '~/routes/tracker.$projectId_.changed'
import { loadBoardChanges } from '~/utils/board-changes.server'
import { readBoardProject } from '~/utils/board-data.server'
import { sessionCookie, testContext } from './context'
import { createTestDb, rowReadingClient } from './d1'

vi.mock(import('~/live/patching'), async original => ({ ...(await original()), servesPatches: vi.fn(() => true) }))

const DAY = 24 * 60 * 60 * 1000
const STATES = ['unstarted', 'unscheduled', 'started', 'accepted', 'closed', 'old'] as const
const PRIVATE_LINK = 'https://github.com/acme/secret/pull/1'

let test: Awaited<ReturnType<typeof createTestDb>>
let prisma: PrismaClient
let context: AppLoadContext
const cookies: Record<'owner' | 'viewer' | 'stranger', string> = { owner: '', viewer: '', stranger: '' }

const newProject = (id: string, isPublic: boolean, owner: string, viewer: string) =>
	prisma.project.create({
		data: {
			id,
			name: id,
			userId: owner,
			isPublic,
			nextStoryNumber: 100,
			pivotalIdsFrom: null,
			createdAt: new Date(Date.now() - 31.5 * DAY),
			labels: { create: { id: `${id}-label`, name: 'billing' } },
			members: {
				create: [
					{ userId: owner, role: 'owner' },
					{ userId: viewer, role: 'viewer' },
				],
			},
		},
	})

beforeAll(async () => {
	test = await createTestDb()
	;({ prisma } = test)
	context = testContext(test.db)
	const people = await Promise.all(
		['owner', 'viewer', 'stranger'].map(name =>
			prisma.user.create({ data: { email: `${name}@example.com`, password: 'x', name: `Secret ${name}` } }),
		),
	)
	const [owner, viewer] = people
	for (const [i, who] of (['owner', 'viewer', 'stranger'] as const).entries())
		cookies[who] = await sessionCookie(context, people[i])
	for (const id of ['open', 'private']) {
		await newProject(id, id === 'open', owner.id, viewer.id)
		await prisma.gitHubRepo.create({ data: { projectId: id, url: 'https://github.com/acme/secret', isPrivate: true } })
		for (const [i, state] of STATES.entries()) {
			const isAccepted = state === 'accepted' || state === 'old'
			await prisma.story.create({
				data: {
					id: `${id}-${state}`,
					projectId: id,
					number: i + 1,
					title: `A story ${state}`,
					description: `Words of ${id}-${state}\n- [ ] one`,
					type: 'feature',
					state: isAccepted ? 'accepted' : state,
					points: 2,
					position: i,
					proofUrl: PRIVATE_LINK,
					requestedById: owner.id,
					acceptedAt: isAccepted ? new Date(Date.now() - (state === 'old' ? 20 : 0.5) * DAY) : null,
					owners: { create: { userId: owner.id } },
					labels: { create: { labelId: `${id}-label` } },
					comments: { create: ['octocat', 'octocat', null].map(githubLogin => ({ content: 'Hi', githubLogin })) },
				},
			})
		}
		// Unstarted waits for the one in the icebox, which waits for the closed one
		for (const [story, blocker] of [
			['unstarted', 'unscheduled'],
			['unscheduled', 'closed'],
		])
			await prisma.storyBlocker.create({ data: { projectId: id, storyId: `${id}-${story}`, blockerId: `${id}-${blocker}` } })
	}
})
afterAll(async () => {
	await prisma.$disconnect()
	await test.dispose()
})

type Who = keyof typeof cookies | null
const request = (path: string, who: Who) =>
	new Request(`http://localhost${path}`, { headers: new Headers(who ? { Cookie: cookies[who] } : {}) })

async function board(projectId: string, who: Who, search = ''): Promise<TrackerLoaderData> {
	return (await boardLoader({ request: request(`/tracker/${projectId}${search}`, who), params: { projectId }, context })).data
}

async function ask(projectId: string, who: Who, ids: readonly string[], story?: string | number): Promise<BoardChanges> {
	const query = new URLSearchParams([...ids.map(id => ['id', id]), ...(story === undefined ? [] : [['story', String(story)]])])
	return loader({ request: request(`/tracker/${projectId}/changed?${query}`, who), params: { projectId }, context })
}

async function refused(projectId: string, who: Who, ids: readonly string[]) {
	const answer: unknown = await ask(projectId, who, ids).catch((thrown: unknown) => thrown)
	if (!(answer instanceof Response)) throw new Error('It was answered')
	return { status: answer.status, text: await answer.text(), headers: [...answer.headers] }
}

const everyId = (projectId: string) => STATES.map(state => `${projectId}-${state}`)

describe('who gets an answer', () => {
	it('is nobody while boards aren’t patched, so tabs from when they were load in full', async () => {
		vi.mocked(servesPatches).mockReturnValueOnce(false)
		expect((await refused('open', 'owner', ['open-started'])).status).toBe(404)
	})

	it('is whoever may see the board; a private one answers like a missing one', async () => {
		for (const who of ['owner', 'viewer'] as const) {
			expect((await ask('private', who, ['private-started'])).currentStories).toMatchObject([{ id: 'private-started' }])
		}
		for (const who of ['stranger', null] as const) {
			expect((await ask('open', who, ['open-started'])).currentStories).toMatchObject([{ id: 'open-started' }])
			const missing = await refused('no-such-board', who, ['private-started'])
			expect(missing.status).toBe(404)
			expect(await refused('private', who, ['private-started'])).toEqual(missing)
			expect(await refused('private', who, [])).toEqual(missing)
		}
	})

	it('can’t tell a story in another project from one that never was, even with access to both', async () => {
		for (const who of [null, 'owner'] as const) {
			const answer = await ask('open', who, ['private-started', 'never-was'], 'private-started')
			expect(answer).toMatchObject({ gone: ['private-started', 'never-was'], unlisted: [], linked: null, descriptions: [] })
			expect(JSON.stringify(answer)).not.toContain('Words of private')
		}
	})
})

describe('the answer', () => {
	it.each<Who>(['owner', 'viewer', 'stranger', null])('has the same cards as the board, for %s', async who => {
		const answer = await ask('open', who, everyId('open'))
		const whole = await board('open', who)
		// In any order: the merge sorts them into the board
		const inOrder = (stories: Story[]) => [...stories].sort((a, b) => a.number - b.number)
		for (const list of ['currentStories', 'iceboxStories', 'acceptedStories'] as const)
			expect(inOrder(answer[list]), list).toEqual(inOrder(whole[list]))
		expect(answer.labels).toEqual(whole.labels)
		expect(answer.unlisted.sort()).toEqual(['open-closed', 'open-old'])
		const { velocity, computedVelocity, measured } = whole.project
		expect(answer.totals).toEqual({ velocity, computedVelocity, measured, doneCount: 2 })
		expect(measured).toBe(true)
		// Else the page would take it for someone else's, or for another iteration's, and load everything each time
		const { access, signedIn, me, iteration } = whole
		expect(answer).toMatchObject({ reader: { access, signedIn, userId: me?.userId ?? null }, iteration })
		expect(mergeBoard(whole, answer, '')).not.toBeNull()
	})

	it.each(STATES.flatMap((state, i) => ([null, 'viewer'] as const).map(who => [state, who, i + 1] as const)))(
		'says of the open story, %s, to %s what the board does',
		async (state, who, number) => {
			const { linkedNumber, openDescription, linkedStory, closedStory } = await board('open', who, `?story=${number}`)
			const { linked } = await ask('open', who, [`open-${state}`], number)
			expect(linked).toEqual({ linkedNumber, openDescription, linkedStory, closedStory })
			expect(linkedNumber).toBe(number)
		},
	)

	it('tells a visitor no name, private link or second mention', async () => {
		const [card] = (await ask('open', null, ['open-started'])).currentStories
		expect(card).toMatchObject({ requestedBy: null, requestedById: null, proofUrl: null, commentCount: 2 })
		const [theirs] = (await ask('open', 'viewer', ['open-started'])).currentStories
		expect(theirs).toMatchObject({ requestedBy: 'Secret owner', proofUrl: PRIVATE_LINK, commentCount: 3 })
		const all = await Promise.all(STATES.map((_, i) => ask('open', null, everyId('open'), i + 1)))
		expect(JSON.stringify(all)).not.toMatch(/Secret|example\.com|acme/)
	})

	it('brings the stories waiting for one, whose cards name it, and theirs no further', async () => {
		const answer = await ask('open', 'owner', ['open-closed'])
		expect(answer.unlisted).toEqual(['open-closed'])
		expect(answer.iceboxStories).toMatchObject([{ id: 'open-unscheduled', closedBlockers: [{ id: 'open-closed' }] }])
		expect(answer.currentStories).toEqual([])
		expect(answer.descriptions.map(d => d.id)).toEqual(['open-closed'])
	})

	it('has the labels alone when asked about no story, and counts nothing accepted unless one was', async () => {
		const answer = await ask('open', 'owner', [])
		expect(answer).toMatchObject({ currentStories: [], iceboxStories: [], acceptedStories: [], totals: null })
		expect(answer.labels).toMatchObject([{ name: 'billing' }])
		expect((await ask('open', 'owner', ['open-started'])).totals).toBeNull()
		expect((await ask('open', 'owner', ['open-old'])).totals).toMatchObject({ doneCount: 2 })
	})

	it('is refused past the number of stories a message names', async () => {
		const many = Array.from({ length: MAX_NAMED_STORIES + 1 }, (_, i) => `s${i}`)
		expect(await refused('open', null, many)).toMatchObject({ status: 400 })
		expect((await ask('open', null, many.slice(1))).gone).toHaveLength(MAX_NAMED_STORIES)
	})
})

describe('on a big board', () => {
	it('reads a few hundred rows for one changed story, not the 2,000 there are', async () => {
		const [owner, viewer] = await prisma.projectMember.findMany({ where: { projectId: 'open' }, orderBy: { role: 'asc' } })
		await newProject('big', true, owner.userId, viewer.userId)
		const rows = Array.from({ length: 2_000 }, (_, i) => ({
			id: `big-${i}`,
			projectId: 'big',
			number: i + 1,
			title: `Story ${i}`,
			type: 'feature',
			state: i % 3 === 0 ? 'accepted' : i % 3 === 1 ? 'unstarted' : 'unscheduled',
			acceptedAt: i % 3 === 0 ? new Date(Date.now() - i * 60_000) : null,
			position: i,
		}))
		for (let i = 0; i < rows.length; i += 200) await prisma.story.createMany({ data: rows.slice(i, i + 200) })
		await prisma.storyLabel.createMany({ data: rows.slice(0, 200).map(({ id }) => ({ storyId: id, labelId: 'big-label' })) })
		await prisma.storyBlocker.createMany({
			data: Array.from({ length: 40 }, (_, i) => ({ projectId: 'big', storyId: `big-${3 * i + 4}`, blockerId: 'big-1' })),
		})
		const reader = rowReadingClient(test.db)
		const project = await readBoardProject(reader.client, 'big')
		if (!project) throw new Error('no project')
		const read = async (ids: string[]) => {
			const before = reader.rows()
			const answer = await loadBoardChanges(reader.client, { projectId: 'big', project, access: 'owner' }, ids, null)
			return { answer, rows: reader.rows() - before }
		}
		const alone = await read(['big-7'])
		expect(alone.answer.currentStories).toMatchObject([{ id: 'big-7' }])
		expect(alone.rows).toBeLessThan(100)
		// About 13 a card, for the 40 waiting for it too
		const awaited = await read(['big-1'])
		expect(awaited.answer.currentStories).toHaveLength(41)
		expect(awaited.rows).toBeLessThan(41 * 15)
		await reader.client.$disconnect()
	})
})
