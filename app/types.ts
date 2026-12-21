import { z } from 'zod'

export const redirectToKey = 'redirectTo'

export const PasswordSchema = z
	.string()
	.min(1, { message: 'Password is required' })
	.min(6, { message: 'Password is too short' })
	.max(100, { message: 'Password is too long' })
export type PasswordSchema = z.infer<typeof PasswordSchema>

export const EmailSchema = z.string().min(1, { message: 'Email is required' }).email({ message: 'Invalid email address' })
export type EmailSchema = z.infer<typeof EmailSchema>

/** The value as a path on this site, or null. Parsed as a browser would, so //host, backslashes and tabs can't leave it. */
export function sameSitePath(value: string | null): string | null {
	if (!value?.startsWith('/') || !URL.canParse(value, 'http://same.site')) return null
	const url = new URL(value, 'http://same.site')
	if (url.origin !== 'http://same.site' || url.pathname.startsWith('//')) return null
	return url.pathname + url.search + url.hash
}

export function getRedirectToFromSearchParams(searchParams: URLSearchParams): string | null {
	return sameSitePath(searchParams.get(redirectToKey))
}
