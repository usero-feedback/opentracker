const encoder = new TextEncoder()

function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
	return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage])
}

function toHex(bytes: Uint8Array): string {
	return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

export function newSalt(): string {
	return toHex(crypto.getRandomValues(new Uint8Array(32)))
}

/** The secret the owner pastes into GitHub. Worked out from the salt each time, so it is never in the database. */
export async function githubSecret(sessionSecret: string, projectId: string, salt: string): Promise<string> {
	const key = await hmacKey(sessionSecret, 'sign')
	return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`github:${projectId}:${salt}`))))
}

/** Checks X-Hub-Signature-256 against the bytes received; `verify` compares in constant time. */
export async function isSigned(secret: string, body: Uint8Array<ArrayBuffer>, header: string | null): Promise<boolean> {
	const hex = /^sha256=([0-9a-f]{64})$/.exec(header ?? '')?.[1]
	if (!hex) return false
	const given = Uint8Array.from({ length: 32 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16))
	return crypto.subtle.verify('HMAC', await hmacKey(secret, 'verify'), given, body)
}
