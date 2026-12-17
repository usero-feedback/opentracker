import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb } from '~/test/d1'
import { createApiKey, isKeyNameViolation } from './api-key-create.server'

let prisma: PrismaClient
let dispose: () => Promise<void>

beforeAll(async () => {
	const db = await createTestDb()
	prisma = db.prisma
	dispose = db.dispose
})

afterAll(async () => {
	await prisma.$disconnect()
	await dispose()
})

describe('createApiKey', () => {
	it('refuses a name already taken, whatever its case', async () => {
		const user = await prisma.user.create({ data: { email: 'case@example.com', password: 'x' } })
		expect(await createApiKey(prisma, user.id, 'Laptop')).toHaveProperty('apiKey')
		expect(await createApiKey(prisma, user.id, 'laptop')).toEqual({ duplicateName: true })
	})

	it('keeps one key when two submits with the same name race past the check', async () => {
		const user = await prisma.user.create({ data: { email: 'race@example.com', password: 'x' } })
		const results = await Promise.all([createApiKey(prisma, user.id, 'CI'), createApiKey(prisma, user.id, 'CI')])
		expect(results.filter(r => 'apiKey' in r)).toHaveLength(1)
		expect(results.filter(r => 'duplicateName' in r)).toHaveLength(1)
		expect(await prisma.apiKey.count({ where: { userId: user.id } })).toBe(1)
	})

	it('lets two people use the same name', async () => {
		const [a, b] = await Promise.all([
			prisma.user.create({ data: { email: 'a@example.com', password: 'x' } }),
			prisma.user.create({ data: { email: 'b@example.com', password: 'x' } }),
		])
		expect(await createApiKey(prisma, a.id, 'Desktop')).toHaveProperty('apiKey')
		expect(await createApiKey(prisma, b.id, 'Desktop')).toHaveProperty('apiKey')
	})

	it('recognises the unique index error from the database', async () => {
		const user = await prisma.user.create({ data: { email: 'index@example.com', password: 'x' } })
		await prisma.apiKey.create({ data: { userId: user.id, name: 'Same', keyHash: 'h1', prefix: 'p' } })
		const error = await prisma.apiKey.create({ data: { userId: user.id, name: 'Same', keyHash: 'h2', prefix: 'p' } }).then(
			() => null,
			(e: unknown) => e,
		)
		expect(isKeyNameViolation(error)).toBe(true)
		const otherError = await prisma.apiKey.create({ data: { userId: user.id, name: 'Other', keyHash: 'h1', prefix: 'p' } }).then(
			() => null,
			(e: unknown) => e,
		)
		expect(isKeyNameViolation(otherError)).toBe(false)
	})
})
