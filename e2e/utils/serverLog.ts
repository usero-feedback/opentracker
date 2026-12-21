import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'

/** What the dev server Playwright started prints. One it found already running prints elsewhere. */
export const SERVER_LOG = join(import.meta.dirname, `../.server-${process.env.E2E_PORT ?? '5188'}.log`)

/** Password reset links logged for this address, oldest first. */
export function resetLinks(email: string): string[] {
	if (!existsSync(SERVER_LOG)) return []
	const lines = readFileSync(SERVER_LOG, 'utf8').split('\n')
	return lines.flatMap(line => line.split(`Password reset link for ${email}: `)[1]?.trim() ?? [])
}

export async function newestResetLink(email: string, count = 1): Promise<string> {
	await expect.poll(() => resetLinks(email).length, { message: `reset links logged for ${email}` }).toBe(count)
	return resetLinks(email).at(-1) ?? ''
}
