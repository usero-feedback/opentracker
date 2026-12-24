import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

const MIGRATIONS_DIR = join(import.meta.dirname, '../../migrations')

function statements(sql: string): string[] {
	const withoutComments = sql
		.split('\n')
		.filter(line => !line.trim().startsWith('--'))
		.join('\n')
	return withoutComments
		.split(/;\s*(?:\n|$)/)
		.map(s => s.trim())
		.filter(s => s.length > 0)
}

export const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR)
	.filter(f => f.endsWith('.sql'))
	.sort()

type D1 = Awaited<ReturnType<Miniflare['getD1Database']>>

/** Runs these migration files, in order, against a test D1. */
export async function applyMigrations(db: D1, files: readonly string[]): Promise<void> {
	for (const file of files) {
		const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
		// One round trip per file: one per statement made setup outlast the hook timeout on a busy machine
		const batch = statements(sql).map(statement => db.prepare(statement))
		if (batch.length > 0) await db.batch(batch)
	}
}

/** An in-memory D1 with no migrations, for testing a migration against rows written before it. */
export async function createEmptyDb(): Promise<{ db: D1; dispose: () => Promise<void> }> {
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: 'export default { fetch() { return new Response(null) } }',
			d1Databases: ['DB'],
		}),
	)
	const db = await mf.getD1Database('DB')
	await db.exec('PRAGMA foreign_keys = ON')
	return { db, dispose: () => mf.dispose() }
}

/** An in-memory D1 with every migration applied, for tests that need real queries. Call dispose() in afterAll. */
export async function createTestDb(): Promise<{ prisma: PrismaClient; db: D1; dispose: () => Promise<void> }> {
	const { db, dispose } = await createEmptyDb()
	await applyMigrations(db, MIGRATION_FILES)
	const prisma = new PrismaClient({ adapter: new PrismaD1(db) })
	return { prisma, db, dispose }
}

/** The statement, with something else done just before it runs. */
function runAfter<T extends object>(statement: T, before: () => Promise<void>): T {
	return new Proxy(statement, {
		get(obj, prop) {
			const value: unknown = Reflect.get(obj, prop)
			if (typeof value !== 'function') return value
			if (prop === 'bind') return (...values: unknown[]) => runAfter(value.apply(obj, values), before)
			return async (...args: unknown[]) => {
				await before()
				return value.apply(obj, args)
			}
		},
	})
}

/** A Prisma client over a test D1 that keeps the statements it sends; `before` runs ahead of each. */
export function countingClient(
	db: D1,
	before?: (sql: string) => Promise<void>,
): { client: PrismaClient; db: D1; count: () => number; sent: () => string[]; reset: () => void } {
	let statements: string[] = []
	const counted = new Proxy(db, {
		get(obj, prop) {
			if (prop === 'prepare') {
				return (sql: string) => {
					statements.push(sql)
					const statement = obj.prepare(sql)
					return before ? runAfter(statement, () => before(sql)) : statement
				}
			}
			const value: unknown = Reflect.get(obj, prop)
			return typeof value === 'function' ? value.bind(obj) : value
		},
	})
	const client = new PrismaClient({ adapter: new PrismaD1(counted) })
	return { client, db: counted, count: () => statements.length, sent: () => statements, reset: () => (statements = []) }
}

/** A Prisma client over a test D1 that adds up the rows its reads go through, which is what D1 bills, and those they send back. */
export function rowReadingClient(db: D1): { client: PrismaClient; db: D1; rows: () => number; returned: () => number } {
	let rows = 0
	let returned = 0
	type Statement = ReturnType<D1['prepare']>
	const counted = (statement: Statement): Statement =>
		new Proxy(statement, {
			get(obj, prop) {
				if (prop === 'bind') return (...values: unknown[]) => counted(obj.bind(...values))
				const value: unknown = Reflect.get(obj, prop)
				if (prop !== 'raw' || typeof value !== 'function') return typeof value === 'function' ? value.bind(obj) : value
				return async (...args: unknown[]) => {
					// raw leaves the count out, so the same read runs once more with it
					const { meta, results } = await obj.all()
					rows += meta.rows_read
					returned += results.length
					return value.apply(obj, args)
				}
			},
		})
	const reading = new Proxy(db, {
		get(obj, prop) {
			if (prop === 'prepare') return (sql: string) => (sql.startsWith('SELECT') ? counted(obj.prepare(sql)) : obj.prepare(sql))
			const value: unknown = Reflect.get(obj, prop)
			return typeof value === 'function' ? value.bind(obj) : value
		},
	})
	const client = new PrismaClient({ adapter: new PrismaD1(reading) })
	return { client, db: reading, rows: () => rows, returned: () => returned }
}
