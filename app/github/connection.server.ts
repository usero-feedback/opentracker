import type { PrismaClient } from '@prisma/client'
import { isTaken } from './claims.server'
import { githubSecret, newSalt } from './signature.server'

const NOTHING_YET = { lastAt: null, lastEvent: null, lastError: null }

/** For the settings page; null while it is off. */
export function githubStatus(prisma: PrismaClient, projectId: string) {
	return prisma.gitHubConnection.findUnique({
		where: { projectId },
		select: { lastAt: true, lastEvent: true, lastError: true },
	})
}

export type GitHubStatus = Awaited<ReturnType<typeof githubStatus>>

/** Turns it on and returns the secret, this once; null when it is on already, so a second click can't replace the first one's. */
export async function connectGitHub(prisma: PrismaClient, projectId: string, sessionSecret: string): Promise<string | null> {
	const secretSalt = newSalt()
	try {
		await prisma.gitHubConnection.create({ data: { projectId, secretSalt } })
	} catch (error) {
		if (isTaken(error)) return null
		throw error
	}
	return githubSecret(sessionSecret, projectId, secretSalt)
}

/** A new secret; the old one stops working at once. Null while it is off. */
export async function renewGitHubSecret(
	prisma: PrismaClient,
	projectId: string,
	sessionSecret: string,
): Promise<string | null> {
	const secretSalt = newSalt()
	// What the old secret received says nothing about the new one
	const renewed = await prisma.gitHubConnection.updateMany({ where: { projectId }, data: { secretSalt, ...NOTHING_YET } })
	return renewed.count === 0 ? null : githubSecret(sessionSecret, projectId, secretSalt)
}

export async function disconnectGitHub(prisma: PrismaClient, projectId: string): Promise<void> {
	await prisma.gitHubConnection.deleteMany({ where: { projectId } })
}

/** Notes how a delivery went, unless the secret it came with has been replaced since. */
export async function recordDelivery(
	prisma: PrismaClient,
	projectId: string,
	secretSalt: string,
	{ event, error }: { event: string; error: string | null },
): Promise<void> {
	await prisma.gitHubConnection.updateMany({
		where: { projectId, secretSalt },
		data: { lastAt: new Date(), lastEvent: event, lastError: error },
	})
}
