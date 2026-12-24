import { Prisma } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import type { Story } from '~/utils/tracker-db.server'
import { CREATE_ATTEMPTS, createWithRetry, isUniqueViolation } from '~/utils/story-number'
import { defaultLabelColor, LABEL_COLORS } from './tools/createLabel'

describe('create_story retry', () => {
	const unique = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
		code: 'P2002',
		clientVersion: 'test',
		meta: { modelName: 'Story', target: ['projectId', 'number'] },
	})
	const duplicateId = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
		code: 'P2002',
		clientVersion: 'test',
		meta: { modelName: 'Story', target: ['id'] },
	})

	it('recognises story-number collisions from Prisma and from the D1 driver message, not duplicate ids', () => {
		expect(isUniqueViolation(unique)).toBe(true)
		expect(isUniqueViolation(duplicateId)).toBe(false)
		expect(isUniqueViolation(new Error('D1_ERROR: UNIQUE constraint failed: Story.projectId, Story.number'))).toBe(true)
		expect(isUniqueViolation(new Error('D1_ERROR: UNIQUE constraint failed: Story.id: SQLITE_CONSTRAINT'))).toBe(false)
		expect(isUniqueViolation(new Error('no such table'))).toBe(false)
		expect(isUniqueViolation('P2002')).toBe(false)
	})

	const created: Story = {
		id: 'ok',
		number: 1,
		pivotalId: null,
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
		acceptedAt: null,
		finishedAt: null,
		blockedReason: null,
		startedAt: null,
		startedBy: null,
		startedByPerson: null,
		startedByEmail: null,
		proofUrl: null,
		requestedBy: null,
		requestedByEmail: null,
		requestedById: null,
		owners: [],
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
