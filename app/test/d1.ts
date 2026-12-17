import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PrismaD1 } from '@prisma/adapter-d1'
import { PrismaClient } from '@prisma/client'
import { Miniflare } from 'miniflare'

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

/** An in-memory D1 with every migration applied, for tests that need real queries. Call dispose() in afterAll. */
export async function createTestDb() {
	const mf = new Miniflare({
		modules: true,
		script: 'export default { fetch() { return new Response(null) } }',
		d1Databases: ['DB'],
	})
	const db = await mf.getD1Database('DB')
	await db.exec('PRAGMA foreign_keys = ON')
	for (const file of readdirSync(MIGRATIONS_DIR)
		.filter(f => f.endsWith('.sql'))
		.sort()) {
		const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
		for (const statement of statements(sql)) await db.prepare(statement).run()
	}
	const prisma = new PrismaClient({ adapter: new PrismaD1(db) })
	return { prisma, db, dispose: () => mf.dispose() }
}
