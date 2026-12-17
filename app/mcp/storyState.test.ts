import { Prisma } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import type { Story, StoryState } from '~/utils/tracker-db.server'
import { applyStoryState, CURRENT_ITERATION, type StateDb } from './storyState'
import { CREATE_ATTEMPTS, createWithRetry, isUniqueViolation } from './tools/createStory'
import { defaultLabelColor, LABEL_COLORS } from './tools/createLabel'

type Call = [string, ...unknown[]]

function fakeDb() {
	const calls: Call[] = []
	const record =
		(name: string) =>
		async (...args: unknown[]) => {
			calls.push([name, ...args.slice(1)])
			return true
		}
	const db: StateDb = {
		moveToIteration: async (_id, iteration) => {
			calls.push(['moveToIteration', iteration])
			return undefined
		},
		updateStoryFields: record('updateStoryFields'),
		startStory: record('startStory'),
		finishStory: record('finishStory'),
		deliverStory: record('deliverStory'),
		acceptStory: record('acceptStory'),
		rejectStory: record('rejectStory'),
	}
	return { db, calls }
}

async function run(from: { state: StoryState; iteration: number | null }, to: StoryState): Promise<Call[]> {
	const { db, calls } = fakeDb()
	await applyStoryState(db, 's1', from, to)
	return calls
}

describe('applyStoryState', () => {
	const icebox = { state: 'unscheduled' as const, iteration: null }
	const current = (state: StoryState) => ({ state, iteration: CURRENT_ITERATION })

	it('moves an icebox story into the current iteration before starting it', async () => {
		expect(await run(icebox, 'started')).toEqual([['updateStoryFields', { iteration: CURRENT_ITERATION }], ['startStory']])
		expect(await run(icebox, 'accepted')).toEqual([['updateStoryFields', { iteration: CURRENT_ITERATION }], ['acceptStory']])
	})

	it('schedules an icebox story as unstarted the way a board drag does', async () => {
		expect(await run(icebox, 'unstarted')).toEqual([['moveToIteration', CURRENT_ITERATION]])
	})

	it('sends a story back to the icebox with its iteration cleared', async () => {
		expect(await run(current('started'), 'unscheduled')).toEqual([['moveToIteration', null]])
	})

	it('uses the board transitions inside the current iteration', async () => {
		expect(await run(current('started'), 'finished')).toEqual([['finishStory']])
		expect(await run(current('finished'), 'delivered')).toEqual([['deliverStory']])
		expect(await run(current('delivered'), 'rejected')).toEqual([['rejectStory']])
		expect(await run(current('started'), 'unstarted')).toEqual([['updateStoryFields', { state: 'unstarted' }]])
	})

	it('is a no-op for the same state, and repairs a story whose iteration was left empty', async () => {
		expect(await run(current('started'), 'started')).toEqual([])
		expect(await run(icebox, 'unscheduled')).toEqual([])
		expect(await run({ state: 'accepted', iteration: null }, 'accepted')).toEqual([
			['updateStoryFields', { iteration: CURRENT_ITERATION }],
		])
		expect(await run({ state: 'unstarted', iteration: null }, 'unstarted')).toEqual([['moveToIteration', CURRENT_ITERATION]])
	})
})

describe('create_story retry', () => {
	const unique = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' })

	it('recognises unique violations from Prisma and from the D1 driver message', () => {
		expect(isUniqueViolation(unique)).toBe(true)
		expect(isUniqueViolation(new Error('D1_ERROR: UNIQUE constraint failed: Story.projectId, Story.number'))).toBe(true)
		expect(isUniqueViolation(new Error('no such table'))).toBe(false)
		expect(isUniqueViolation('P2002')).toBe(false)
	})

	const created: Story = {
		id: 'ok',
		number: 1,
		title: 't',
		description: '',
		type: 'feature',
		state: 'unscheduled',
		points: null,
		labels: [],
		commentCount: 0,
		priority: false,
		iteration: null,
		position: 0,
		deadline: null,
		createdAt: new Date(0),
		updatedAt: new Date(0),
	}

	it('retries a story-number race, but not other errors, and gives up after the last attempt', async () => {
		let attempts = 0
		const story = await createWithRetry(async () => {
			attempts++
			if (attempts < 2) throw unique
			return created
		})
		expect(story).toBe(created)
		expect(attempts).toBe(2)

		attempts = 0
		await expect(
			createWithRetry(async () => {
				attempts++
				throw unique
			}),
		).rejects.toBe(unique)
		expect(attempts).toBe(CREATE_ATTEMPTS)

		attempts = 0
		await expect(
			createWithRetry(async () => {
				attempts++
				throw new Error('boom')
			}),
		).rejects.toThrow('boom')
		expect(attempts).toBe(1)
	})
})

describe('create_label colour', () => {
	it('picks a stable palette colour from the name', () => {
		expect(LABEL_COLORS).toContain(defaultLabelColor('onboarding'))
		expect(defaultLabelColor('onboarding')).toBe(defaultLabelColor('onboarding'))
	})
})
