export function errorToString(error: unknown): string {
	if (typeof error === 'string') return error
	if (error instanceof Error) return messageIn(error)
	const message = messageOf(error)
	if (message !== undefined) return message
	if (typeof error === 'object') return asJson(error)
	return String(error)
}

// Anything can be thrown, and logging it must never throw again
function asJson(value: object | null): string {
	try {
		return JSON.stringify(value) ?? String(value)
	} catch {
		return Object.prototype.toString.call(value)
	}
}

// A query Prisma refuses is quoted whole, emails and all, before the last paragraph says what was wrong with it
const quotesQuery = (error: Error) => error.name === 'PrismaClientValidationError'

const messageIn = (error: Error): string =>
	quotesQuery(error)
		? (error.message
				.trim()
				.split(/\n\s*\n/)
				.at(-1) ?? '')
		: error.message

/** All there is to say about an error: its name and message, where it was thrown, and what caused it. */
export function describeError(error: unknown, depth = 0): string {
	if (!(error instanceof Error)) return errorToString(error)
	const title = `${error.name}: ${messageIn(error)}`
	const thrownAt = typeof error.stack === 'string' ? error.stack : ''
	const stack = quotesQuery(error)
		? thrownAt
				.split('\n')
				.filter(line => /^\s+at /.test(line))
				.join('\n')
		: thrownAt
	// Cloudflare logs the stack alone, and some stacks don't start with the message
	const text = error.message !== '' && stack.includes(error.message) ? stack : [title, stack].filter(Boolean).join('\n')
	if (error.cause === undefined || error.cause === null || depth === 3) return text
	return `${text}\nCaused by: ${describeError(error.cause, depth + 1)}`
}

export function is404(error: unknown): boolean {
	if (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number') {
		return error.status === 404
	}
	const message = error instanceof Error ? error.message : messageOf(error)
	return message?.includes('404') ?? false
}

// Plain objects shaped like { message } or { error }, e.g. a parsed JSON error body.
function messageOf(error: unknown): string | undefined {
	if (typeof error !== 'object' || error === null) return undefined
	if ('message' in error && typeof error.message === 'string') return error.message
	if ('error' in error && typeof error.error === 'string') return error.error
	return undefined
}
