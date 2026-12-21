import type { PrismaClient } from '@prisma/client'
import { applyPullRequest, applyPush } from './apply.server'
import { PingPayload, PullRequestPayload, PushPayload, type Repository } from './payload'

// A push of several hundred commits. Anyone can send this much before we know the signature, and a Worker has 128 MB for all of them
export const MAX_BODY_BYTES = 1024 * 1024
// Several times a usual push. All we read and hash for an address that keeps sending bad signatures
export const SMALL_BODY_BYTES = 256 * 1024

/** The body as sent, or null once it is over `max`, whatever its Content-Length claims. */
export async function readBody(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
	if (Number(request.headers.get('Content-Length')) > max) return null
	const chunks: Uint8Array<ArrayBuffer>[] = []
	let size = 0
	const reader = request.body?.getReader()
	while (reader) {
		const { done, value } = await reader.read()
		if (done) break
		size += value.byteLength
		if (size > max) {
			await reader.cancel()
			return null
		}
		chunks.push(value)
	}
	return new Uint8Array(await new Blob(chunks).arrayBuffer())
}

function parseJson(body: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder().decode(body))
	} catch {
		return undefined
	}
}

export interface Delivery {
	repository: Repository | undefined
	/** Returns what went wrong, for the settings page, or null */
	apply: (prisma: PrismaClient, projectId: string) => Promise<string | null>
}

const NOTHING = async () => null

/** What a delivery asks for, or null when it isn't what GitHub sends for that event. Events we don't read ask for nothing. */
export function readDelivery(event: string, body: Uint8Array): Delivery | null {
	const payload = parseJson(body)
	switch (event) {
		case 'push': {
			const push = PushPayload.safeParse(payload).data
			return push ? { repository: push.repository, apply: (prisma, id) => applyPush(prisma, id, push) } : null
		}
		case 'pull_request': {
			const pull = PullRequestPayload.safeParse(payload).data
			return pull ? { repository: pull.repository, apply: (prisma, id) => applyPullRequest(prisma, id, pull) } : null
		}
		case 'ping': {
			const ping = PingPayload.safeParse(payload).data
			return ping ? { repository: ping.repository, apply: NOTHING } : null
		}
		default:
			return { repository: undefined, apply: NOTHING }
	}
}
