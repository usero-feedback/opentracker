import { Prisma, type PrismaClient } from '@prisma/client'
import { sameKeyName } from '~/components/ApiKeysSection'
import { apiKeyStorageFields, generateApiKey } from './api-auth.server'

export type CreateApiKeyResult = { apiKey: string } | { duplicateName: true } | { sessionEnded: true }

// The check catches names differing only in case; the unique index catches two submits racing past it
export async function createApiKey(
	prisma: PrismaClient,
	user: { id: string; sessionVersion: number },
	name: string,
): Promise<CreateApiKeyResult> {
	const userId = user.id
	const keys = await prisma.apiKey.findMany({ where: { userId }, select: { name: true } })
	if (keys.some(k => sameKeyName(k.name, name))) return { duplicateName: true }
	const apiKey = generateApiKey()
	const { keyHash, prefix } = await apiKeyStorageFields(apiKey)
	try {
		await prisma.apiKey.create({ data: { userId, name, keyHash, prefix } })
	} catch (error) {
		if (isKeyNameViolation(error)) return { duplicateName: true }
		throw error
	}
	// A reset raises the version before it deletes keys, so one of the two always removes a key made during it
	const now = await prisma.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } })
	if (now?.sessionVersion !== user.sessionVersion) {
		await prisma.apiKey.deleteMany({ where: { userId, keyHash } })
		return { sessionEnded: true }
	}
	return { apiKey }
}

export type RenameApiKeyResult = { renamed: boolean } | { duplicateName: true }

/** Only this user's key; renamed is false when they have no such key. */
export async function renameApiKey(prisma: PrismaClient, userId: string, id: string, name: string): Promise<RenameApiKeyResult> {
	const others = await prisma.apiKey.findMany({ where: { userId, id: { not: id } }, select: { name: true } })
	if (others.some(k => sameKeyName(k.name, name))) return { duplicateName: true }
	try {
		const { count } = await prisma.apiKey.updateMany({ where: { id, userId }, data: { name } })
		return { renamed: count > 0 }
	} catch (error) {
		if (isKeyNameViolation(error)) return { duplicateName: true }
		throw error
	}
}

export function isKeyNameViolation(error: unknown): boolean {
	if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
		const target = error.meta?.target
		return Array.isArray(target) ? target.includes('name') : typeof target === 'string' && target.includes('name')
	}
	return error instanceof Error && /UNIQUE constraint failed: ApiKey\.userId, ApiKey\.name/.test(error.message)
}
