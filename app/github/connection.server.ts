import type { PrismaClient } from '@prisma/client'
import { ABANDONED_MS, isTaken } from './claims.server'
import { githubSecret, newSalt } from './signature.server'

const NOTHING_YET = { lastAt: null, lastEvent: null, lastError: null }

// Written when work on a delivery starts and replaced when it ends, so it stays only when that work was cut off
export const NOT_FINISHED = 'Not finished. Redeliver it from GitHub.'
/** When sending it again is sure to help: Cloudflare stops the work within 30 seconds, and what it had claimed is free a while later. */
export const NOT_FINISHED_MS = 30_000 + ABANDONED_MS

export interface GitHubStatus {
	lastAt: Date | null
	lastEvent: string | null
	lastError: string | null
	/** The last delivery came in moments ago and may still be moving stories */
	isRunning: boolean
}

/** For the settings page; null while it is off. */
export async function githubStatus(prisma: PrismaClient, projectId: string, now: Date): Promise<GitHubStatus | null> {
	const status = await prisma.gitHubConnection.findUnique({
		where: { projectId },
		select: { lastAt: true, lastEvent: true, lastError: true },
	})
	if (!status) return null
	const { lastAt, lastError } = status
	const isRunning = lastError === NOT_FINISHED && lastAt !== null && now.getTime() - lastAt.getTime() < NOT_FINISHED_MS
	return { ...status, lastError: isRunning ? null : lastError, isRunning }
}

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
export async function renewGitHubSecret(prisma: PrismaClient, projectId: string, sessionSecret: string): Promise<string | null> {
	const secretSalt = newSalt()
	// What the old secret received says nothing about the new one
	const renewed = await prisma.gitHubConnection.updateMany({ where: { projectId }, data: { secretSalt, ...NOTHING_YET } })
	return renewed.count === 0 ? null : githubSecret(sessionSecret, projectId, secretSalt)
}

export async function disconnectGitHub(prisma: PrismaClient, projectId: string): Promise<void> {
	await prisma.gitHubConnection.deleteMany({ where: { projectId } })
}

/** Notes a delivery as the last one, unless the secret it came with has been replaced since. */
export async function recordDelivery(
	prisma: PrismaClient,
	projectId: string,
	secretSalt: string,
	{ event, error, at }: { event: string; error: string | null; at: Date },
): Promise<void> {
	await prisma.gitHubConnection.updateMany({
		where: { projectId, secretSalt },
		data: { lastAt: at, lastEvent: event, lastError: error },
	})
}

/** Notes how the delivery recorded at `at` went, unless another has come since: that one may have been cut off. */
export async function finishDelivery(
	prisma: PrismaClient,
	projectId: string,
	secretSalt: string,
	{ error, at }: { error: string | null; at: Date },
): Promise<void> {
	await prisma.gitHubConnection.updateMany({ where: { projectId, secretSalt, lastAt: at }, data: { lastError: error } })
}
