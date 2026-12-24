// What the board sends for Done: its newest iterations, not every accepted story
import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import type { LoaderFunctionArgs } from 'react-router'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loader } from '~/routes/tracker.$projectId'
import { sessionCookie, testContext } from './context'
import { createFarDb } from './far-db'

const DAY = 24 * 60 * 60 * 1000
const far = createFarDb()
const prisma = new PrismaClient({ adapter: new PrismaD1(far.db as unknown as ConstructorParameters<typeof PrismaD1>[0]) })
let cookie: string

async function project(id: string, userId: string, stories: Array<{ acceptedAt: Date | null; updatedAt?: Date }>) {
	await prisma.project.create({
		data: {
			id,
			name: id,
			userId,
			nextStoryNumber: stories.length + 1,
			createdAt: new Date(Date.now() - 100 * DAY),
			members: { create: { userId, role: 'owner' } },
		},
	})
	for (let i = 0; i < stories.length; i += 200)
		await prisma.story.createMany({
			data: stories.slice(i, i + 200).map((story, j) => ({
				projectId: id,
				number: i + j + 1,
				title: `Story ${i + j + 1}`,
				type: 'feature',
				state: 'accepted',
				points: 1,
				...story,
			})),
		})
}

beforeAll(async () => {
	const user = await prisma.user.create({ data: { email: 'ann@example.com', password: 'x' } })
	cookie = await sessionCookie(testContext(far.db), user)
	// Five a day, back past the project's start; every tenth has no accept date
	await project(
		'steady',
		user.id,
		Array.from({ length: 1000 }, (_, i) => {
			const at = new Date(Date.now() - Math.floor(i / 5) * DAY)
			return i % 10 === 0 ? { acceptedAt: null, updatedAt: at } : { acceptedAt: at }
		}),
	)
	const imported = new Date(Date.now() - 50 * DAY)
	await project(
		'imported',
		user.id,
		Array.from({ length: 1000 }, (_, i) => (i % 2 ? { acceptedAt: imported } : { acceptedAt: null, updatedAt: imported })),
	)
	await project(
		'small',
		user.id,
		Array.from({ length: 199 }, (_, i) => ({ acceptedAt: new Date(Date.now() - i * DAY) })),
	)
})

afterAll(async () => {
	await prisma.$disconnect()
	far.close()
})

async function load(projectId: string, search = '?view=done') {
	const answer = await loader({
		request: new Request(`http://localhost/tracker/${projectId}${search}`, { headers: { Cookie: cookie } }),
		context: testContext(far.db),
		params: { projectId },
	} as unknown as LoaderFunctionArgs)
	const { doneStories, doneWindow, linkedStory, stats } = answer.data
	return { numbers: (doneStories ?? []).map(s => s.number).sort((a, b) => a - b), doneWindow, linkedStory, stats }
}

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

describe('the Done view', () => {
	it('sends the newest whole iterations of 1,000 accepted stories, with the full count', async () => {
		const { numbers, doneWindow, stats } = await load('steady')
		expect(numbers.length).toBeGreaterThanOrEqual(200)
		expect(numbers.length).toBeLessThan(240)
		expect(numbers).toEqual(upTo(numbers.length))
		expect(doneWindow).toMatchObject({ limit: 200, hidden: 1000 - numbers.length, points: {} })
		expect(stats.doneCount).toBe(1000)
	})

	it('sends more when the URL asks, and in the end everything', async () => {
		const more = await load('steady', '?view=done&show=400')
		expect(more.numbers.length).toBeGreaterThanOrEqual(400)
		expect(more.numbers).toEqual(upTo(more.numbers.length))
		const whole = await load('steady', '?view=done&show=1000')
		expect(whole.numbers).toEqual(upTo(1000))
		expect(whole.doneWindow).toEqual({ limit: 1000, from: null, hidden: 0, points: {} })
	})

	it('cuts one huge iteration, and still gives all its points', async () => {
		const first = await load('imported')
		expect(first.numbers).toHaveLength(200)
		expect(first.doneWindow?.hidden).toBe(800)
		expect(Object.values(first.doneWindow?.points ?? {})).toEqual([1000])
		const second = await load('imported', '?view=done&show=400')
		expect(second.numbers).toHaveLength(400)
		expect(second.numbers).toEqual(expect.arrayContaining(first.numbers))
	})

	it('sends a linked story from before the window too, with its iteration’s points', async () => {
		const { numbers, doneWindow, linkedStory } = await load('steady', '?view=done&story=900')
		expect(linkedStory?.number).toBe(900)
		expect(doneWindow?.hidden).toBe(1000 - numbers.length - 1)
		expect(Object.values(doneWindow?.points ?? {})).toEqual([35])
		expect((await load('steady', '?view=done&story=3')).linkedStory).toBeNull()
	})

	it('sends everything under 200', async () => {
		const { numbers, doneWindow } = await load('small')
		expect(numbers).toEqual(upTo(199))
		expect(doneWindow).toEqual({ limit: 200, from: null, hidden: 0, points: {} })
	})

	it('leaves every other view without it', async () => {
		expect((await load('steady', '')).doneWindow).toBeNull()
	})
})
