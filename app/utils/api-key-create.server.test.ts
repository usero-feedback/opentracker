import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb } from '~/test/d1'
import { createApiKey, isKeyNameViolation, renameApiKey } from './api-key-create.server'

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

	it('renames by the same rule, to its own name in another case too', async () => {
		const user = await prisma.user.create({ data: { email: 'rename@example.com', password: 'x' } })
		await Promise.all([createApiKey(prisma, user.id, 'Laptop'), createApiKey(prisma, user.id, 'Desktop')])
		const laptop = await prisma.apiKey.findFirstOrThrow({ where: { userId: user.id, name: 'Laptop' } })
		expect(await renameApiKey(prisma, user.id, laptop.id, 'DESKTOP')).toEqual({ duplicateName: true })
		expect(await renameApiKey(prisma, user.id, laptop.id, 'laptop')).toEqual({ renamed: true })
		expect(await renameApiKey(prisma, user.id, laptop.id, 'Mac mini')).toEqual({ renamed: true })
		expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: laptop.id } })).name).toBe('Mac mini')
	})

	it('keeps names apart when two renames race past the check', async () => {
		const user = await prisma.user.create({ data: { email: 'rename-race@example.com', password: 'x' } })
		await Promise.all([createApiKey(prisma, user.id, 'A'), createApiKey(prisma, user.id, 'B')])
		const keys = await prisma.apiKey.findMany({ where: { userId: user.id } })
		const results = await Promise.all(keys.map(k => renameApiKey(prisma, user.id, k.id, 'Same')))
		expect(results.filter(r => 'duplicateName' in r)).toHaveLength(1)
	})

	it("never renames someone else's key", async () => {
		const [mine, theirs] = await Promise.all([
			prisma.user.create({ data: { email: 'mine@example.com', password: 'x' } }),
			prisma.user.create({ data: { email: 'theirs@example.com', password: 'x' } }),
		])
		await createApiKey(prisma, theirs.id, 'Theirs')
		const key = await prisma.apiKey.findFirstOrThrow({ where: { userId: theirs.id } })
		expect(await renameApiKey(prisma, mine.id, key.id, 'Mine now')).toEqual({ renamed: false })
		expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).name).toBe('Theirs')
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
