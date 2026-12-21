import type { AppLoadContext } from 'react-router'
import { createStorage, createUserSession } from '~/utils/session.server'

/** A load context over a test D1. The board loader, action and session helpers only read DB and the session vars. */
export function testContext(db: unknown, vars: Record<string, string> = {}): AppLoadContext {
	const env = { DB: db, SESSION_SECRET: 'test-session-secret', ENVIRONMENT: 'local', DASHBOARD_URL: 'http://localhost', ...vars }
	// The generated Env type lists every var in .dev.vars, which these paths never read
	return {
		cloudflare: { env, ctx: { waitUntil: () => {}, passThroughOnException: () => {} } },
		liveChanges: new Set<string>(),
		webhookEvents: [],
	} as unknown as AppLoadContext
}

/** The Cookie header for a signed-in user. */
export async function sessionCookie(
	context: AppLoadContext,
	user: { id: string; email: string; sessionVersion?: number },
): Promise<string> {
	const { id, email, sessionVersion = 0 } = user
	const session = await createUserSession({ id, email, sessionVersion }, context)
	const setCookie = await createStorage(context).commitSession(session)
	return setCookie.split(';')[0]
}
