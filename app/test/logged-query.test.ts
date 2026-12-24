import { afterAll, beforeAll, expect, it } from 'vitest'
import { describeError, errorToString } from '~/utils/errorToString'
import { createTestDb } from './d1'

let db: Awaited<ReturnType<typeof createTestDb>>
beforeAll(async () => {
	db = await createTestDb()
})
afterAll(() => db.dispose())

it('a query Prisma refuses is logged by what was wrong with it, never by what was asked for', async () => {
	const where = { email: 'bob@example.com', nickname: 'bob' }
	const error: unknown = await db.prisma.user.findFirst({ where }).catch((e: unknown) => e)
	expect(error).toMatchObject({ name: 'PrismaClientValidationError', message: expect.stringContaining('bob@example.com') })

	for (const text of [errorToString(error), describeError(error), describeError(new Error('Sign in failed', { cause: error }))]) {
		expect(text).toContain('nickname')
		expect(text).not.toContain('bob')
	}
	expect(describeError(error)).toMatch(/^PrismaClientValidationError: .*\n\s+at /)
})
