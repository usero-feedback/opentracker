import {
	AppLoadContext,
	Session,
	SessionData,
	UNSAFE_DataWithResponseInit,
	createCookie,
	createCookieSessionStorage,
	data,
	redirect,
} from 'react-router'
import { z } from 'zod'
import { getRedirectToFromSearchParams, redirectToKey } from '~/types'
import { contextToBackendConfig } from '~/utils/backendConfig'
import { getPrisma } from '~/utils/db.server'
import type { Person } from '~/utils/person-name'
import { routes } from '~/utils/routes'
import { signedInHintCookie } from '~/utils/signedInHint'
import { BackendToastConfig } from '~/utils/ToasterTypes'

export const sessionMaxAge = 60 * 60 * 24 * 360

export const createSessionCookie = (context: AppLoadContext) => {
	const config = contextToBackendConfig(context)
	return createCookie('__sessionTracker', {
		// Local dev runs over plain http, so the Secure flag would make the browser drop the cookie.
		secure: isSecureEnvironment(context),
		secrets: [config.sessionSecret],
		sameSite: 'lax',
		path: '/',
		maxAge: sessionMaxAge,
		httpOnly: true,
	})
}

export const createStorage = (context: AppLoadContext) => {
	const storage = createCookieSessionStorage({
		cookie: createSessionCookie(context),
	})
	overrideExpiration(storage)
	return storage
}

export function getUserSession(request: Request, context: AppLoadContext, storage = createStorage(context)): Promise<Session> {
	return storage.getSession(request.headers.get('Cookie'))
}

export async function getUser(request: Request, context: AppLoadContext): Promise<UserSessionInfo | null> {
	const session = await getUserSession(request, context)
	return getUserFromSession(session, context)
}
export async function getUserFromSession(session: Session<SessionData, SessionData>, context: AppLoadContext) {
	const user = UserSessionInfo.safeParse(session.get(userKey))
	if (!user.success) return null
	const account = await currentAccount(user.data.id, context)
	return account !== null && sessionVersionOf(session) === account.sessionVersion ? user.data : null
}

/** Who the session cookie says it is, before the database has said the session still stands. Only for starting reads early. */
export async function claimedUserId(request: Request, context: AppLoadContext): Promise<string | null> {
	const session = await getUserSession(request, context)
	return UserSessionInfo.safeParse(session.get(userKey)).data?.id ?? null
}

/** The signed-in person with the name they chose, which the session cookie doesn't hold: it would go stale in other browsers. */
export async function asPerson(user: UserSessionInfo, context: AppLoadContext): Promise<Person & { id: string }> {
	return { id: user.id, email: user.email, name: (await currentAccount(user.id, context))?.name ?? null }
}

/** The account version this session was made at; one that can't be read is -1, which no account has. */
export function sessionVersionOf(session: Session<SessionData, SessionData>): number {
	return SessionVersion.safeParse(session.get(sessionVersionKey)).data ?? -1
}

// Several loaders ask in one request; they share one read
type Account = { sessionVersion: number; name: string | null }
const currentAccounts = new WeakMap<AppLoadContext, Map<string, Promise<Account | null>>>()

function currentAccount(userId: string, context: AppLoadContext): Promise<Account | null> {
	const accounts = currentAccounts.get(context) ?? new Map<string, Promise<Account | null>>()
	currentAccounts.set(context, accounts)
	const known = accounts.get(userId)
	if (known) return known
	// Prisma's own promise only runs once awaited, and again each time
	const read = getPrisma({ context })
		.user.findUnique({ where: { id: userId }, select: { sessionVersion: true, name: true } })
		.then(user => user)
	accounts.set(userId, read)
	return read
}

export async function requireUser(request: Request, context: AppLoadContext, redirectTo?: string) {
	const user = await getUser(request, context)
	if (!user) {
		const redirectString = getLoginRedirectString(request, redirectTo)
		throw redirect(redirectString)
	}
	return user
}
export function getLoginRedirectString(request: Request, redirectTo: string = buildRedirectTo(request)) {
	const redirectSearchParams = new URLSearchParams([[redirectToKey, encodeURI(redirectTo)]])
	return `${routes.login}?${redirectSearchParams.toString()}`
}

export async function logout(request: Request, context: AppLoadContext) {
	const redirectTo = getRedirectToFromRequest(request)
	const session = await getUserSession(request, context)
	const storage = createStorage(context)
	const headers = new Headers()
	headers.append('Set-Cookie', await storage.destroySession(session))
	headers.append('Set-Cookie', signedInHintCookie(false, isSecureEnvironment(context)))
	return redirect(redirectTo, { headers })
}

export type SessionMutator = (s: Session<SessionData, SessionData>) => void

export async function createUserSessionAndRedirect(
	user: SignedInUser,
	context: AppLoadContext,
	redirectTo: string,
	request?: Request,
) {
	const session = await createUserSession(user, context, request)
	const response = await updateSessionAndRedirect(context, session, () => {}, redirectTo)
	response.headers.append('Set-Cookie', signedInHintCookie(true, isSecureEnvironment(context)))
	return response
}

export function isSecureEnvironment(context: AppLoadContext): boolean {
	// Safari drops Secure cookies on http://localhost, so nobody could sign in to a dev server
	if (import.meta.env.DEV) return false
	return !['dev', 'local'].includes(contextToBackendConfig(context).environment)
}
export async function createUserSession(user: SignedInUser, context: AppLoadContext, request?: Request) {
	const storage = createStorage(context)
	// reuse the old session so we can do stuff like save the data wthe user filled out before logging in and carry it across
	const session = await (request ? getUserSession(request, context) : storage.getSession())
	session.set(userKey, { id: user.id, email: user.email } satisfies UserSessionInfo)
	session.set(sessionVersionKey, user.sessionVersion)
	return session
}
const userKey = 'user'
const sessionVersionKey = 'sessionVersion'
// Sessions from before versions carry none and count as 0, as their accounts do
const SessionVersion = z.number().int().default(0)

export const UserSessionInfo = z.object({
	id: z.string(),
	email: z.string(),
})
export type UserSessionInfo = z.infer<typeof UserSessionInfo>

/** The version comes from the same read that proved who they are, so a sign-in racing a reset is ended by it. */
export type SignedInUser = UserSessionInfo & { sessionVersion: number }

export async function updateSessionAndReturn<S = {}>(
	context: AppLoadContext,
	session: Session<SessionData, SessionData>,
	sessionMutator: SessionMutator,
	dataArg: S,
): Promise<UNSAFE_DataWithResponseInit<S>> {
	const storage = createStorage(context)
	sessionMutator(session)
	return data(dataArg, {
		headers: {
			'Set-Cookie': await storage.commitSession(session),
		},
	})
}
export async function updateSessionAndRedirect(
	context: AppLoadContext,
	session: Session<SessionData, SessionData>,
	sessionMutator: SessionMutator,
	redirectTo: string,
) {
	const storage = createStorage(context)
	sessionMutator(session)
	return redirect(redirectTo, {
		headers: {
			'Set-Cookie': await storage.commitSession(session),
		},
	})
}

export function buildRedirectTo(request: Request): string {
	const url = new URL(request.url)
	return url.pathname + url.search
}
export function getRedirectToFromRequest(request: Request, defaultVal?: string): string {
	const url = new URL(request.url)
	return getRedirectToFromSearchParams(url.searchParams) ?? defaultVal ?? routes.home
}

const toastKey = 'toast'
export function flashToast(session: Session<SessionData, SessionData>, config: Omit<BackendToastConfig, 'id'>) {
	const backendConfig: BackendToastConfig = { ...config, id: Date.now() }
	session.flash(toastKey, backendConfig)
}
export async function getSessionToast(session: Session<SessionData, SessionData>): Promise<BackendToastConfig | undefined> {
	return session.get(toastKey) as BackendToastConfig | undefined
}

function overrideExpiration(storage: ReturnType<typeof createStorage>) {
	// we have to do this because every time you commit the session you overwrite it
	// so we store the expiration time in the cookie and reset it every time we commit
	const originalCommitSession = storage.commitSession

	Object.defineProperty(storage, 'commitSession', {
		value: async function commitSession(...args: Parameters<typeof originalCommitSession>) {
			const [session, options] = args
			if (options?.expires) {
				session.set('expires', options.expires)
			}
			if (options?.maxAge) {
				session.set('expires', new Date(Date.now() + options.maxAge * 1000))
			}
			const expires = session.has('expires') ? new Date(session.get('expires')) : undefined
			const setCookieHeader = await originalCommitSession(session, {
				...options,
				expires,
			})
			return setCookieHeader
		},
	})
}
