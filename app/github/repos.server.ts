import type { PrismaClient } from '@prisma/client'

/** Notes whether a repository is private, as GitHub last said. Runs before anything links to it. */
export async function rememberRepo(
	prisma: PrismaClient,
	projectId: string,
	repo: { html_url: string; private: boolean },
): Promise<void> {
	const url = repo.html_url.toLowerCase()
	await prisma.gitHubRepo.upsert({
		where: { projectId_url: { projectId, url } },
		create: { projectId, url, isPrivate: repo.private },
		update: { isPrivate: repo.private },
	})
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
