import { Prisma, type PrismaClient } from '@prisma/client'
import { sameKeyName } from '~/components/ApiKeysSection'
import { apiKeyStorageFields, generateApiKey } from './api-auth.server'

export type CreateApiKeyResult = { apiKey: string } | { duplicateName: true }

// The check catches names differing only in case; the unique index catches two submits racing past it
export async function createApiKey(prisma: PrismaClient, userId: string, name: string): Promise<CreateApiKeyResult> {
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
	return { apiKey }
}

export function isKeyNameViolation(error: unknown): boolean {
	if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
		const target = error.meta?.target
		return Array.isArray(target) ? target.includes('name') : typeof target === 'string' && target.includes('name')
	}
	return error instanceof Error && /UNIQUE constraint failed: ApiKey\.userId, ApiKey\.name/.test(error.message)
}
