import { createHash } from 'node:crypto'

// Bodies shaped like the ones GitHub sends, with the fields we ignore too: emails, distinct, both people on a commit

export const sha = (seed: string) => createHash('sha1').update(seed).digest('hex')

export interface Repo {
	id?: number
	name?: string
	isPrivate?: boolean
}

function repository({ id = 186853002, name = 'web', isPrivate = false }: Repo) {
	const url = `https://github.com/acme/${name}`
	return {
		id,
		node_id: 'MDEwOlJlcG9zaXRvcnkxODY4NTMwMDI=',
		name,
		full_name: `acme/${name}`,
		private: isPrivate,
		owner: { login: 'acme', id: 21031067, type: 'Organization', site_admin: false },
		html_url: url,
		description: null,
		fork: false,
		url: `https://api.github.com/repos/acme/${name}`,
		default_branch: 'main',
		visibility: isPrivate ? 'private' : 'public',
	}
}

const person = (login: string) => ({
	login,
	id: 583231,
	avatar_url: 'https://avatars.githubusercontent.com/u/583231?v=4',
	html_url: `https://github.com/${login}`,
	type: 'User',
	site_admin: false,
})

export interface CommitInput {
	message: string
	id?: string
	author?: string
	distinct?: boolean
}

function commit({ message, id = sha(message), author = 'Ana Lopez', distinct = true }: CommitInput, url: string) {
	const signature = { name: author, email: 'ana.private@example.com', username: 'ana-l', date: '2026-12-21T10:00:00+11:00' }
	return {
		id,
		tree_id: sha(`tree ${id}`),
		distinct,
		message,
		timestamp: '2026-12-21T10:00:00+11:00',
		url: `${url}/commit/${id}`,
		author: signature,
		committer: { name: 'GitHub', email: 'noreply@github.com', username: 'web-flow' },
		added: [],
		removed: [],
		modified: ['app/tax.ts'],
	}
}

export function pushPayload(
	commits: Array<CommitInput | string>,
	{
		repo = {},
		branch = 'main',
		by = 'octocat',
		...flags
	}: { repo?: Repo; branch?: string; by?: string; created?: boolean; deleted?: boolean; forced?: boolean } = {},
) {
	const repositoryJson = repository(repo)
	const all = commits.map(c => commit(typeof c === 'string' ? { message: c } : c, repositoryJson.html_url))
	return {
		ref: `refs/heads/${branch}`,
		before: sha('before'),
		after: all.at(-1)?.id ?? sha('after'),
		repository: repositoryJson,
		pusher: { name: by, email: 'octocat.private@example.com' },
		sender: person(by),
		created: false,
		deleted: false,
		forced: false,
		base_ref: null,
		compare: `${repositoryJson.html_url}/compare/a...b`,
		commits: all,
		head_commit: all.at(-1) ?? null,
		...flags,
	}
}

export function pullPayload(
	action: string,
	{
		repo = {},
		by = 'octocat',
		number = 7,
		title = 'Round tax to cents',
		body = null,
		draft = false,
		merged = false,
		association = 'MEMBER',
		headRepoId = repo.id ?? 186853002,
	}: {
		repo?: Repo
		by?: string
		number?: number
		title?: string
		body?: string | null
		draft?: boolean
		merged?: boolean
		association?: string
		headRepoId?: number | null
	},
) {
	const base = repository(repo)
	const url = `${base.html_url}/pull/${number}`
	return {
		action,
		number,
		pull_request: {
			url: `https://api.github.com/repos/${base.full_name}/pulls/${number}`,
			id: 279147437,
			html_url: url,
			number,
			state: action === 'closed' ? 'closed' : 'open',
			locked: false,
			title,
			user: person('ana-l'),
			body,
			draft,
			merged,
			merged_by: merged ? person(by) : null,
			merge_commit_sha: merged ? sha('merge') : null,
			author_association: association,
			head: {
				label: 'acme:tax',
				ref: 'tax',
				sha: sha('head'),
				repo: headRepoId === null ? null : { ...base, id: headRepoId },
			},
			base: { label: 'acme:main', ref: 'main', sha: sha('base'), repo: base },
			commits: 1,
		},
		repository: base,
		sender: person(by),
	}
}

export function pingPayload(repo: Repo = {}) {
	return {
		zen: 'Speak like a human.',
		hook_id: 109948940,
		hook: { type: 'Repository', id: 109948940, name: 'web', active: true, events: ['pull_request', 'push'] },
		repository: repository(repo),
		sender: person('octocat'),
	}
}
