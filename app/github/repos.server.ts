import type { PrismaClient } from '@prisma/client'
import { projectChanged } from '~/live/notify.server'
import { REPO_ROWS_PER_INSERT, splitEvery } from '~/utils/pivotal-import/chunks'

/** Notes whether a repository is private, as GitHub last said. Runs before a delivery links to it, but cards may already. */
export async function rememberRepo(
	prisma: PrismaClient,
	projectId: string,
	repo: { html_url: string; private: boolean },
): Promise<void> {
	const url = repo.html_url.toLowerCase()
	const where = { projectId_url: { projectId, url } }
	const known = await prisma.gitHubRepo.findUnique({ where, select: { isPrivate: true } })
	if (known?.isPrivate === repo.private) return
	// Visitors' cards lose their links into it, or get them back
	if (known || repo.private) projectChanged(prisma, projectId, 'everything')
	await prisma.gitHubRepo.upsert({
		where,
		create: { projectId, url, isPrivate: repo.private },
		update: { isPrivate: repo.private },
	})
}

/** The private repositories of a project just made from an export, before any story links to one. */
export async function importPrivateRepos(prisma: PrismaClient, projectId: string, urls: readonly string[]): Promise<void> {
	const rows = [...new Set(urls.map(url => url.toLowerCase()))].map(url => ({ projectId, url, isPrivate: true }))
	for (const part of splitEvery(rows, REPO_ROWS_PER_INSERT)) await prisma.gitHubRepo.createMany({ data: part })
}

async function privateRepos(prisma: PrismaClient, projectId: string): Promise<string[]> {
	const repos = await prisma.gitHubRepo.findMany({ where: { projectId, isPrivate: true }, select: { url: true } })
	return repos.map(repo => repo.url)
}

const isWithin = (url: string, repo: string) => url.toLowerCase().startsWith(`${repo}/`)

/** For a public board's visitors: takes proof links into private repositories off, since the link alone names them. */
export async function privateProofHider(prisma: PrismaClient, projectId: string) {
	const repos = await privateRepos(prisma, projectId)
	return <T extends { proofUrl: string | null }>(story: T): T => {
		const { proofUrl } = story
		return proofUrl !== null && repos.some(repo => isWithin(proofUrl, repo)) ? { ...story, proofUrl: null } : story
	}
}

/** A story moving to another project takes along that its proof link is private. */
export async function carryPrivateRepo(prisma: PrismaClient, from: string, to: string, proofUrl: string | null): Promise<void> {
	if (proofUrl === null) return
	const repo = (await privateRepos(prisma, from)).find(url => isWithin(proofUrl, url))
	if (repo) await rememberRepo(prisma, to, { html_url: repo, private: true })
}
