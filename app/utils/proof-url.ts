import { z } from 'zod'

export const PROOF_URL_MAX = 2000

export function isProofUrl(value: string): boolean {
	if (value.length > PROOF_URL_MAX) return false
	try {
		const url = new URL(value)
		return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0
	} catch {
		return false
	}
}

export const proofUrlArg = z
	.string()
	.trim()
	.max(PROOF_URL_MAX)
	.refine(isProofUrl, 'Must be an http or https URL, e.g. https://github.com/org/repo/pull/42.')

/** "github.com/org/repo/pull/42": host and path, no scheme, www or trailing slash. */
export function proofUrlLabel(value: string): string {
	try {
		const url = new URL(value)
		const path = url.pathname.replace(/\/+$/, '')
		return `${url.hostname.replace(/^www\./, '')}${path}`
	} catch {
		return value
	}
}

export function isPullRequestUrl(value: string): boolean {
	return /\/(pull|pulls|merge_requests|pull-requests)\/\d+/.test(value)
}
