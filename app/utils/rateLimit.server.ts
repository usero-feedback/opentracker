import { AppLoadContext, data } from 'react-router'
import { checkRateLimit, isAtRateLimit, MCP_TOOL_CALLS_PER_MINUTE } from '~/mcp/rateLimit'
import { createStorage, flashToast, getUserSession } from '~/utils/session.server'

// Same in-memory per-isolate window as the MCP limiter; good enough until there's a reason for a Durable Object.
export const AUTH_ATTEMPTS_PER_MINUTE = 10
export const API_REQUESTS_PER_MINUTE = MCP_TOOL_CALLS_PER_MINUTE

const tooManyRequests = (retryAfterSeconds: number) => `Too many requests. Try again in ${retryAfterSeconds}s.`

/** IPv6 by its /64, since one connection holds a whole one. */
function network(ip: string): string {
	if (!ip.includes(':') || ip.includes('.')) return ip
	const [head, tail] = ip.split('::').map(part => part.split(':').filter(Boolean))
	const zeros = tail ? Array<string>(8 - head.length - tail.length).fill('0') : []
	return [...head, ...zeros, ...(tail ?? [])].slice(0, 4).join(':')
}

/** Who to count a request against. */
export function clientIp(request: Request): string {
	return network(request.headers.get('cf-connecting-ip') ?? 'unknown')
}

/** Counts one sign-in attempt from this IP; null while it is under the limit. */
export function authRateLimitMessage(request: Request, scope: 'login' | 'signup' | 'google' | 'reset') {
	const verdict = checkRateLimit(`${scope}:${clientIp(request)}`, AUTH_ATTEMPTS_PER_MINUTE)
	if (verdict.allowed) return null
	const { retryAfterSeconds } = verdict
	return { message: tooManyRequests(retryAfterSeconds), retryAfterSeconds }
}

/** Per-IP limit for login, signup and password resets. Returns a 429 (with a toast flashed) once exceeded, otherwise null. */
export async function authRateLimitResponse(request: Request, context: AppLoadContext, scope: 'login' | 'signup' | 'reset') {
	const limited = authRateLimitMessage(request, scope)
	if (!limited) return null
	const { message, retryAfterSeconds } = limited
	const session = await getUserSession(request, context)
	flashToast(session, { title: message, variant: 'destructive' })
	return data(message, {
		status: 429,
		headers: {
			'Retry-After': String(retryAfterSeconds),
			'Set-Cookie': await createStorage(context).commitSession(session),
		},
	})
}

export const GITHUB_FAILURES_PER_MINUTE = 60
export const GITHUB_DELIVERIES_PER_MINUTE = 120

const githubFailures = (request: Request) => `github-failed:${clientIp(request)}`

/** Counts a delivery whose signature is wrong against its address. */
export function countGitHubFailure(request: Request): void {
	checkRateLimit(githubFailures(request), GITHUB_FAILURES_PER_MINUTE)
}

/** Never a reason to refuse a good one: GitHub sends every project's deliveries, and anyone's bad ones, from the same addresses. */
export function hasManyGitHubFailures(request: Request): boolean {
	return isAtRateLimit(githubFailures(request), GITHUB_FAILURES_PER_MINUTE)
}

/** For a delivery whose signature is good. */
export function requireGitHubDeliveryLimit(projectId: string): void {
	requireRateLimit(`github:${projectId}`, GITHUB_DELIVERIES_PER_MINUTE)
}

/** Per-API-key limit for REST routes. */
export function requireApiRateLimit(apiKeyId: string): void {
	requireRateLimit(`api:${apiKeyId}`, API_REQUESTS_PER_MINUTE)
}

/** One search can read a whole project, so more keys don't mean more searches. */
export function requireApiSearchLimit(userId: string): void {
	requireRateLimit(`api-search:${userId}`, API_REQUESTS_PER_MINUTE)
}

/** Throws a JSON 429 once exceeded. */
function requireRateLimit(key: string, limit: number): void {
	const verdict = checkRateLimit(key, limit)
	if (verdict.allowed) return
	throw new Response(JSON.stringify({ error: tooManyRequests(verdict.retryAfterSeconds) }), {
		status: 429,
		headers: { 'Content-Type': 'application/json', 'Retry-After': String(verdict.retryAfterSeconds) },
	})
}
