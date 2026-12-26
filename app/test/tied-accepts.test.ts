// Stories imported together share an accept date and a last change, so only their numbers can put them in one order everywhere
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mergeBoard } from '~/live/merge-board'
import { loader as boardLoader } from '~/routes/tracker.$projectId'
import { loader as changedLoader } from '~/routes/tracker.$projectId_.changed'
import { sessionCookie, testContext } from './context'
import { createFarDb } from './far-db'

vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

const far = createFarDb()
const prisma = far.newClient()
let cookie: string

beforeAll(async () => {
	const owner = await prisma.user.create({ data: { email: 'ana@example.com', password: 'x' } })
	cookie = await sessionCookie(testContext(far.db), owner)
	await prisma.project.create({
		data: { id: 'p1', name: 'Acme', userId: owner.id, members: { create: { userId: owner.id, role: 'owner' } } },
	})
	const together = new Date()
	await prisma.story.createMany({
		data: [3, 1, 4, 2].map(number => ({
			id: `s${number}`,
			projectId: 'p1',
			number,
			title: `Story ${number}`,
			type: 'feature',
			state: 'accepted',
			acceptedAt: together,
			updatedAt: together,
		})),
	})
})
afterAll(async () => {
	await prisma.$disconnect()
	far.close()
})

const argsFor = (path: string) => ({
	request: new Request(`http://localhost/tracker/p1${path}`, { headers: { Cookie: cookie } }),
	params: { projectId: 'p1' },
	context: testContext(far.db),
})
const numbers = (stories: ReadonlyArray<{ number: number }> | undefined) => stories?.map(s => s.number)

it.each([1, 2, 3, 4])('a comment on story %s leaves it in its place, patched or loaded', async number => {
	const before = (await boardLoader(argsFor(''))).data
	// Moves no date
	await prisma.comment.create({ data: { storyId: `s${number}`, content: 'Nice' } })
	const patched = mergeBoard(before, await changedLoader(argsFor(`/changed?id=s${number}`)), '')
	const fresh = (await boardLoader(argsFor(''))).data
	expect(numbers(patched?.acceptedStories)).toEqual(numbers(fresh.acceptedStories))
})
