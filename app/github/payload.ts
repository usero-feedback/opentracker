import { z } from 'zod'

// Just the fields we read; emails in the payload are dropped here and never stored

// github.com or a company's own server, with nothing that could end a markdown link
export const RepositoryUrl = z.string().regex(/^https?:\/\/[\w.-]+(:\d+)?\/[\w.-]+\/[\w.-]+$/)

const Repository = z.object({
	id: z.number().int(),
	html_url: RepositoryUrl,
	private: z.boolean(),
	default_branch: z.string(),
})
export type Repository = z.infer<typeof Repository>

const UNKNOWN = 'unknown'
const Login = z
	.string()
	.regex(/^[\w.-]{1,100}(\[bot\])?$/)
	.catch(UNKNOWN)
const Sender = z.object({ login: Login }).catch({ login: UNKNOWN })

export const PingPayload = z.object({ repository: Repository.optional() })

export const PushPayload = z.object({
	ref: z.string(),
	created: z.boolean(),
	deleted: z.boolean(),
	forced: z.boolean(),
	repository: Repository,
	sender: Sender,
	// Oldest first, 2048 at most
	commits: z.array(
		z.object({
			id: z.string().regex(/^[0-9a-f]{40,64}$/),
			message: z.string(),
			author: z.object({ name: z.string() }),
		}),
	),
})
export type Push = z.infer<typeof PushPayload>

export const PullRequestPayload = z.object({
	action: z.string(),
	repository: Repository,
	sender: Sender,
	pull_request: z.object({
		number: z.number().int().positive(),
		title: z.string(),
		body: z.string().nullable(),
		draft: z.boolean().default(false),
		merged: z.boolean().default(false),
		author_association: z.string(),
		user: Sender,
		// Null once the fork it came from is deleted
		head: z.object({ repo: z.object({ id: z.number().int() }).nullable() }),
	}),
})
export type PullRequestEvent = z.infer<typeof PullRequestPayload>
