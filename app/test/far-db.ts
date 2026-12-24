import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import { MIGRATION_FILES } from './d1'

// No new query for this long means the page is waiting for the ones it has sent
const QUIET_MS = 40

/** An in-memory D1 that counts trips: queries sent together share one, a query that needs an answer first starts another. */
export function createFarDb() {
	const sqlite = new DatabaseSync(':memory:')
	for (const file of MIGRATION_FILES) sqlite.exec(readFileSync(join(import.meta.dirname, '../../migrations', file), 'utf8'))
	sqlite.exec('PRAGMA foreign_keys = ON')

	let watching = false
	let trips: string[][] = []
	let waiting: Array<{ sql: string; answer: () => void }> = []
	let quiet: ReturnType<typeof setTimeout> | undefined

	// Held until nothing else is asked, so a slow machine can't turn one trip into two
	function trip<T>(sql: string, run: () => T): Promise<T> {
		if (!watching) return Promise.resolve().then(run)
		return new Promise((resolve, reject) => {
			const answer = () => {
				try {
					resolve(run())
				} catch (error) {
					reject(error)
				}
			}
			waiting.push({ sql, answer })
			clearTimeout(quiet)
			quiet = setTimeout(() => {
				const together = waiting
				waiting = []
				trips.push(together.map(q => q.sql))
				for (const query of together) query.answer()
			}, QUIET_MS)
		})
	}

	function prepare(sql: string, args: SQLInputValue[] = []) {
		const all = () => sqlite.prepare(sql).all(...args)
		return {
			bind: (...values: SQLInputValue[]) => prepare(sql, values),
			raw: ({ columnNames = false } = {}) =>
				trip(sql, () => {
					const statement = sqlite.prepare(sql)
					statement.setReturnArrays(true)
					const rows: unknown[] = statement.all(...args)
					return columnNames ? [statement.columns().map(column => column.name), ...rows] : rows
				}),
			run: () =>
				trip(sql, () => {
					const { changes, lastInsertRowid } = sqlite.prepare(sql).run(...args)
					return { results: [], success: true, meta: { changes: Number(changes), last_row_id: Number(lastInsertRowid) } }
				}),
			all: () => trip(sql, () => ({ results: all(), success: true, meta: { changes: 0, last_row_id: 0 } })),
			first: () => trip(sql, () => all()[0] ?? null),
		}
	}

	const db = { prepare: (sql: string) => prepare(sql), exec: (sql: string) => trip(sql, () => sqlite.exec(sql)) }
	return {
		db,
		/** A client over it; the adapter only calls what `db` has */
		newClient: () => new PrismaClient({ adapter: new PrismaD1(db as unknown as ConstructorParameters<typeof PrismaD1>[0]) }),
		/** What this asked the database, one list per trip. */
		async watch<T>(run: () => Promise<T>): Promise<{ result: T; trips: string[][] }> {
			trips = []
			watching = true
			try {
				const result = await run()
				return { result, trips }
			} finally {
				watching = false
			}
		},
		close: () => sqlite.close(),
	}
}
