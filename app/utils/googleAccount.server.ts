import { Prisma, type PrismaClient } from '@prisma/client'
import type { GoogleIdentity } from '~/utils/google.server'
import type { SignedInUser } from '~/utils/session.server'

export type GoogleMatch =
	| { status: 'signIn'; user: SignedInUser; created: boolean }
	/** The account was opened without proving the address, so whoever holds it, or is logged in to it, may not be this person */
	| { status: 'confirm'; userId: string }
	| { status: 'linkedElsewhere' }

const SIGNED_IN = { id: true, email: true, sessionVersion: true } satisfies Prisma.UserSelect
const MAX_TRIES = 3

/** Null when another request got there first: the row is taken (P2002) or no longer unlinked (P2025). */
async function unlessRaced<T>(write: Promise<T>): Promise<T | null> {
	try {
		return await write
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2025'].includes(error.code)) return null
		throw error
	}
}

/** Links only an account no Google identity has, and never moves a link. */
export function linkGoogle(prisma: PrismaClient, userId: string, google: GoogleIdentity): Promise<SignedInUser | null> {
	const { googleId, email } = google
	return unlessRaced(
		// The address too, in case it changed while the password was checked
		prisma.user.update({ where: { id: userId, email, AND: { googleId: null } }, data: { googleId }, select: SIGNED_IN }),
	)
}

/** Finds or creates the account for a Google identity: by Google id, then by address, then new. */
export async function matchGoogleAccount(prisma: PrismaClient, google: GoogleIdentity): Promise<GoogleMatch> {
	const { googleId, email } = google
	for (let tries = 0; tries < MAX_TRIES; tries++) {
		const linked = await prisma.user.findUnique({ where: { googleId }, select: SIGNED_IN })
		if (linked) return { status: 'signIn', user: linked, created: false }

		const sameEmail = await prisma.user.findUnique({ where: { email }, select: { id: true, googleId: true } })
		if (sameEmail) {
			if (sameEmail.googleId === googleId) continue
			if (sameEmail.googleId !== null) return { status: 'linkedElsewhere' }
			return { status: 'confirm', userId: sameEmail.id }
		}

		const user = await unlessRaced(prisma.user.create({ data: { email, googleId, password: '' }, select: SIGNED_IN }))
		if (user) return { status: 'signIn', user, created: true }
	}
	throw new Error('The account kept changing during Google sign-in')
}

/** For someone Google vouches for who doesn't know the password: whoever set it loses every way in. Projects stay. */
export async function resetAndLinkGoogle(
	prisma: PrismaClient,
	userId: string,
	google: GoogleIdentity,
): Promise<SignedInUser | null> {
	// D1 has no transactions, so the link goes last: a failure halfway asks again instead of leaving a key working
	const { count } = await prisma.user.updateMany({
		where: { id: userId, email: google.email, googleId: null },
		data: { password: '', sessionVersion: { increment: 1 } },
	})
	if (count === 0) return null
	await Promise.all([
		prisma.apiKey.deleteMany({ where: { userId } }),
		// Else a second account of theirs could still join
		prisma.projectInvite.deleteMany({ where: { invitedByUserId: userId, acceptedAt: null } }),
	])
	return linkGoogle(prisma, userId, google)
}
