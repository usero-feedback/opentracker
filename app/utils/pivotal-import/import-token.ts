// Proves a project came from this user's import start, so only that import can add chunks to it or delete it
export const IMPORT_TOKEN_TTL_MS = 2 * 60 * 60 * 1000

const encoder = new TextEncoder()

async function sign(secret: string, message: string): Promise<string> {
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
	const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)))
	return Array.from(signature, byte => byte.toString(16).padStart(2, '0')).join('')
}

const message = (userId: string, projectId: string, issuedAt: number) => `pivotal-import:${userId}:${projectId}:${issuedAt}`

export async function createImportToken(secret: string, userId: string, projectId: string, now = new Date()): Promise<string> {
	const issuedAt = now.getTime()
	return `${issuedAt}.${await sign(secret, message(userId, projectId, issuedAt))}`
}

export async function isValidImportToken(
	secret: string,
	userId: string,
	projectId: string,
	token: string,
	now = new Date(),
): Promise<boolean> {
	const [issued, signature, ...rest] = token.split('.')
	const issuedAt = Number(issued)
	if (rest.length > 0 || signature === undefined || !Number.isSafeInteger(issuedAt)) return false
	const age = now.getTime() - issuedAt
	if (age < 0 || age > IMPORT_TOKEN_TTL_MS) return false
	return constantTimeEqual(signature, await sign(secret, message(userId, projectId, issuedAt)))
}

function constantTimeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false
	let diff = 0
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
	return diff === 0
}
