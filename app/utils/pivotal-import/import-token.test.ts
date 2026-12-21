import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb } from '~/test/d1'
import { createImportToken, IMPORT_TOKEN_TTL_MS, isValidImportToken } from './import-token'
import { abortImport, ImportNotFoundError, importStories, startImport } from './import.server'

const SECRET = 'test-secret'
const NOW = new Date('2026-12-17T12:00:00Z')
const start = {
	type: 'start' as const,
	name: 'Imported',
	projectStart: null,
	iterationLength: null,
	velocity: null,
	labels: [],
	nextStoryNumber: 1,
}

describe('import token', () => {
	it('is valid only for the same user, project and secret, within its lifetime', async () => {
		const token = await createImportToken(SECRET, 'u1', 'p1', NOW)
		expect(await isValidImportToken(SECRET, 'u1', 'p1', token, NOW)).toBe(true)
		expect(await isValidImportToken(SECRET, 'u1', 'p2', token, NOW)).toBe(false)
		expect(await isValidImportToken(SECRET, 'u2', 'p1', token, NOW)).toBe(false)
		expect(await isValidImportToken('other', 'u1', 'p1', token, NOW)).toBe(false)
		expect(await isValidImportToken(SECRET, 'u1', 'p1', token, new Date(NOW.getTime() + IMPORT_TOKEN_TTL_MS + 1))).toBe(false)
		expect(await isValidImportToken(SECRET, 'u1', 'p1', 'garbage', NOW)).toBe(false)
		expect(await isValidImportToken(SECRET, 'u1', 'p1', `${NOW.getTime() + 1000}.${token.split('.')[1]}`, NOW)).toBe(false)
	})
})

describe('abortImport', () => {
	let prisma: PrismaClient
	let dispose: () => Promise<void>
	let userId: string

	beforeAll(async () => {
		const db = await createTestDb()
		prisma = db.prisma
		dispose = db.dispose
		userId = (await prisma.user.create({ data: { email: 'me@example.com', password: 'x' } })).id
	})

	afterAll(async () => {
		await prisma.$disconnect()
		await dispose()
	})

	it('deletes the project its own import created', async () => {
		const { projectId, importToken } = await startImport(prisma, userId, start, SECRET, NOW)
		await abortImport(prisma, userId, projectId, { secret: SECRET, token: importToken }, NOW)
		expect(await prisma.project.findUnique({ where: { id: projectId } })).toBeNull()
	})

	it('never deletes a project without its import token, or once the import is long over', async () => {
		const real = await prisma.project.create({ data: { name: 'Real work', userId } })
		const other = await startImport(prisma, userId, start, SECRET, NOW)
		const later = new Date(NOW.getTime() + IMPORT_TOKEN_TTL_MS + 1)
		await expect(abortImport(prisma, userId, real.id, { secret: SECRET, token: other.importToken }, NOW)).rejects.toThrow(
			ImportNotFoundError,
		)
		await expect(
			abortImport(prisma, userId, other.projectId, { secret: SECRET, token: other.importToken }, later),
		).rejects.toThrow(ImportNotFoundError)
		await expect(importStories(prisma, userId, real.id, [], { secret: SECRET, token: other.importToken }, NOW)).rejects.toThrow(
			ImportNotFoundError,
		)
		expect(await prisma.project.count({ where: { id: { in: [real.id, other.projectId] } } })).toBe(2)
	})
})
