// A board kept up to date from live messages and /changed must equal one loaded afresh, for everyone, whatever is done to the project.
// Each run is random. A failure names its seed and the change behind it: SEED=123 npx vitest run app/test/board-changes.test.ts
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardChanges, Story, TrackerLoaderData } from '~/components/tracker/types'
import { driftBetween } from '~/live/board-drift'
import { HeardChanges } from '~/live/heard-changes'
import { loadBoard } from '~/live/load-board'
import { mergeBoard } from '~/live/merge-board'
import type { LiveMessage } from '~/live/messages'
import { servesPatches } from '~/live/patching'
import { MCP_TOOLS } from '~/mcp/registry'
import { ACTION_INTENTS } from '~/routes/tracker.$projectId'
import { readBoardUrl } from '~/utils/board-url'
import { iterationNumberAt, iterationStartDate } from '~/utils/iterations'
import { AT_ONCE, createWorld, PROJECTS, seeded, type ProjectId, type Who } from './board-world'
import { createFarDb } from './far-db'

// The AWS SDK doesn't load under vitest; email is unconfigured here anyway
vi.mock('@aws-sdk/client-ses', () => ({ SESClient: class {}, SendEmailCommand: class {} }))

vi.mock(import('~/live/patching'), async original => ({ ...(await original()), servesPatches: vi.fn(() => true) }))

/** What /changed says to each load under way. */
const asked = vi.hoisted(
	() => new WeakMap<AbortSignal, (search: string, ids: readonly string[]) => Promise<BoardChanges | null>>(),
)
vi.mock(import('~/live/fetch-changes'), async importOriginal => {
	const { wholeAnswer } = await importOriginal()
	return {
		wholeAnswer,
		fetchChanges: async (_, search, ids, signal) => {
			const answer = await asked.get(signal)?.(search, ids)
			if (answer === null) return null
			const changes = wholeAnswer(answer, ids)
			if (!changes) throw new Error('The page would refuse this answer')
			return changes
		},
	}
})

const SEED = Number(process.env.SEED ?? Date.now() % 1_000_000)
const CHANGES = Number(process.env.CHANGES ?? 300)
const SEARCHES = ['', '', '?view=icebox', '?view=mine']
const READERS: ReadonlyArray<[ProjectId, Who]> = [
	['main', 'ana'],
	['main', 'vic'],
	['main', null],
	['other', 'ana'],
	['other', null],
]

let next = seeded(SEED)
const random = () => next()
// Its own sequence for each test, so one of them alone goes as it does among the others
beforeEach(() => void (next = seeded(SEED)))
afterEach(() => void vi.useRealTimers())
beforeAll(() => {
	// Drops land at a random spot between their neighbours
	vi.spyOn(Math, 'random').mockImplementation(random)
	// Each Prisma client says that D1 has no transactions, and each GitHub delivery makes one
	vi.spyOn(console, 'info').mockImplementation(() => {})
})
const closing: Array<() => void> = []
afterAll(() => {
	vi.restoreAllMocks()
	for (const close of closing) close()
})

/** Its own database: SQLite inside this process, 25 times faster than the D1 in workerd and as strict about keys and references. */
function openDb() {
	const far = createFarDb()
	closing.push(far.close)
	return { ...far, prisma: far.newClient() }
}

/** Every kind of change once, in a random order, before any comes again. */
function* shuffled(kinds: readonly string[]): Generator<string, never> {
	for (;;)
		yield* kinds
			.map(kind => [random(), kind] as const)
			.sort()
			.map(([, kind]) => kind)
}

const cardsOf = (board: TrackerLoaderData) => [
	...board.currentStories,
	...board.iceboxStories,
	...board.acceptedStories,
	...(board.linkedStory ? [board.linkedStory] : []),
	...(board.closedStory ? [board.closedStory] : []),
]

/** A board without what a patched one can't know: an epic's progress, and the text of a story opened since, which its card asks for. */
function comparable(board: TrackerLoaderData, patched: TrackerLoaderData): TrackerLoaderData {
	const { linkedNumber, openDescription } = patched
	const isAskedLater = linkedNumber !== null && openDescription === null
	const epics = board.epics.map(({ progress: _, ...epic }) => epic as (typeof board.epics)[number])
	return { ...board, epics, lastChange: undefined, openDescription: isAskedLater ? null : board.openDescription }
}

/** What differs between two boards, in words, so a failure says which story a write forgot. */
function differences(patched: TrackerLoaderData, fresh: TrackerLoaderData): string[] {
	const [mine, theirs] = [comparable(patched, patched), comparable(fresh, patched)]
	const said: string[] = []
	for (const list of ['currentStories', 'iceboxStories', 'acceptedStories'] as const) {
		const order = (stories: Story[]) => stories.map(s => `#${s.number}`).join(' ')
		if (order(mine[list]) !== order(theirs[list])) said.push(`${list}: ${order(mine[list])}, not ${order(theirs[list])}`)
	}
	const now = new Map(cardsOf(theirs).map(s => [s.id, s]))
	for (const card of cardsOf(mine)) {
		const wanted = now.get(card.id)
		if (!wanted) continue
		const fields = new Set([...Object.keys(card), ...Object.keys(wanted)]) as Set<keyof Story>
		for (const field of fields) {
			const [is, was] = [JSON.stringify(wanted[field]), JSON.stringify(card[field])]
			if (is !== was) said.push(`#${card.number} ${field}: ${was}, not ${is}`)
		}
	}
	return said
}

/** `search` is the address both are of. */
function expectSame(board: TrackerLoaderData, fresh: TrackerLoaderData, search: string, at: string): void {
	expect(differences(board, fresh), at).toEqual([])
	expect(comparable(board, board), at).toEqual(comparable(fresh, board))
	expectNoDrift(board, fresh, search, at)
}

/** What the page itself would report, of a board that is right. */
function expectNoDrift(board: TrackerLoaderData, fresh: TrackerLoaderData, search: string, at: string): void {
	expect(driftBetween({ ...board, lastChange: fresh.lastChange }, fresh, search), `${at}: a false alarm`).toBeNull()
}

const messageFor = (told: Array<{ projectId: string; message: LiveMessage }>, projectId: string) =>
	told.filter(t => t.projectId === projectId).map(t => t.message)

describe(`random changes, SEED=${SEED}`, () => {
	// With the clock stopped everything done shares one time, so only a last sort key can order it
	it.each([
		['as time goes on', false],
		['with the clock stopped', true],
	])(
		'leave every board as a fresh load has it, from the stories each change names, %s',
		{ timeout: 600_000 },
		async (_, isStopped) => {
			if (isStopped) vi.useFakeTimers({ toFake: ['Date'] })
			const { prisma, db } = openDb()
			const world = await createWorld(prisma, db, random)
			const boards = await Promise.all(
				READERS.map(async ([projectId, who]) => ({
					projectId,
					who,
					search: '',
					/** Its address changed since what it shows was loaded */
					hasMoved: false,
					shown: await world.load(projectId, who, ''),
				})),
			)
			const landed = new Set<string>()
			const patched = new Set<string>()
			const deck = shuffled(world.kinds)

			const writers = MCP_TOOLS.filter(t => !t.readOnly).map(t => `MCP ${t.name}`)
			const needed = [...world.kinds, ...writers, ...ACTION_INTENTS.map(intent => `board ${intent}`)]
			const bulk =
				/setVelocity|setPublic|epic|update_project|create_project|private or public|member|settings|import|taken back|accepted story (deleted|moved)|one position/i
			const missing = () => ({
				'never went through': needed.filter(kind => !landed.has(kind)),
				'only ever reloaded': world.kinds.filter(kind => !bulk.test(kind) && !patched.has(kind)),
			})
			// Some kinds need a story that is accepted or closed, and there may be none each time their turn comes
			const isShort = () => CHANGES >= 200 && Object.values(missing()).some(kinds => kinds.length > 0)

			for (let i = 0; i < CHANGES || (isShort() && i < 3 * CHANGES); i++) {
				// A private board shows a visitor nothing, so it doesn't stay one for long
				const isPrivate = boards.some(b => b.shown === null)
				const kind = isPrivate && world.chance(0.5) ? 'board setPublic' : deck.next().value
				// Often to a story someone has open: that is the one a board says most of, and in ways of its own
				const isAimed = world.chance(0.5)
				const open = boards.flatMap(({ projectId, search }) => (projectId === 'main' ? [readBoardUrl(search).story] : []))
				const { landed: isLanded, told } = await world.change(kind, isAimed ? open.filter(link => link !== null) : [])
				if (isLanded) landed.add(kind)

				await Promise.all(
					boards.map(async board => {
						const { projectId, who, shown: before } = board
						const at = `SEED=${SEED} change ${i}, ${kind}: ${projectId}${board.search} for ${who ?? 'a visitor'}`
						const messages = messageFor(told, projectId)
						const names = messages.map(m => (m.n === undefined ? undefined : m.stories))
						const fresh = await world.load(projectId, who, board.search)
						if (messages.length === 0 && !board.hasMoved) {
							expect(before === null, `${at} came or went, and nobody was told`).toBe(fresh === null)
							if (before && fresh) expectSame(before, fresh, board.search, `${at}, and nobody was told`)
							return
						}
						board.shown = fresh
						board.hasMoved = false
						if (before === null || fresh === null || names.includes(undefined)) return
						const ids = [...new Set(names.flatMap(stories => stories ?? []))]
						const changes = await world.ask(projectId, who, board.search, ids)
						if (!changes) throw new Error('/changed is turned off')
						const merged = mergeBoard(before, changes, board.search)
						if (merged === null) return
						if (messages.length > 0) patched.add(kind)

						expectSame(merged, fresh, board.search, `${at} names ${ids.join(', ') || 'no story'}`)
						// The page tells by the objects what changed
						const { linkedStory = null, closedStory = null } = changes.linked ?? {}
						const answered = new Set(cardsOf({ ...merged, ...changes, linkedStory, closedStory }).map(s => s.id))
						expect(merged.currentStories, at).not.toBe(before.currentStories)
						const old = new Map(cardsOf(before).map(s => [s.id, s]))
						for (const card of cardsOf(merged))
							expect(card === old.get(card.id), `${at}, #${card.number} is the same object`).toBe(!answered.has(card.id))
						board.shown = merged
					}),
				)

				if (world.chance(0.2)) {
					// Opening a story, or another view, loads nothing: the next answer has to bring the board to its new address
					const board = world.pick(boards)
					const cards = board.shown ? cardsOf(board.shown) : []
					const story = cards.length > 0 ? world.pick(cards) : null
					const isOpening = story !== null && world.chance(0.6)
					board.search = isOpening ? `?story=${world.chance(0.5) ? story.number : story.id}` : world.pick(SEARCHES)
					// Or one on no list: closed, or accepted long ago
					const other = world.chance(0.5) ? await world.offBoard(board.projectId) : null
					if (other) board.search = `?story=${world.chance(0.5) ? other.number : other.id}`
					else if (world.chance(0.2)) board.search = `?story=${1 + Math.floor(random() * 27)}`
					board.hasMoved = world.chance(0.5)
					const fresh = await world.load(board.projectId, board.who, board.search)
					// Should the 15 minutes be up just now
					if (board.shown && fresh)
						expectNoDrift(board.shown, fresh, board.search, `SEED=${SEED} change ${i}, now at ${board.search}`)
					if (!board.hasMoved) board.shown = fresh
				}
			}

			if (isShort()) expect(missing(), 'kinds of change').toEqual({ 'never went through': [], 'only ever reloaded': [] })
		},
	)

	it(
		'leave them right when messages are lost, doubled or swapped, and loads finish in any order',
		{ timeout: 600_000 },
		async () => {
			const { prisma, db } = openDb()
			let isCounterDown = false
			const prepare = (sql: string) => {
				if (isCounterDown && sql.startsWith('INSERT') && sql.includes('BoardChange')) throw new Error('D1 is away')
				return db.prepare(sql)
			}
			const world = await createWorld(prisma, { ...db, prepare }, random)
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
			const open = async (who: Who, search: string) => new Tab(world, who, search, await loaded(world, who, search))
			const tabs = await Promise.all([open('ana', ''), open('ana', '?story=5'), open('vic', '?view=mine'), open(null, '')])
			// A tab whose board turns private has nothing left to compare
			const deck = shuffled(world.kinds.filter(kind => kind !== 'board setPublic'))

			for (let i = 1; i <= CHANGES; i++) {
				isCounterDown = world.chance(0.03)
				const kind = deck.next().value
				const { told } = await world.change(kind)
				for (const tab of tabs) {
					// A change without a number can't be missed: nothing would ever show it
					for (const message of messageFor(told, 'main')) if (isCounterDown || !world.chance(0.08)) tab.receive(message)
					await tab.goOn()
				}
				if (i % 15 > 0) continue

				// Once a change gets through, whatever was lost before it shows as a gap
				isCounterDown = false
				const last = await world.change('board create')
				for (const tab of tabs) {
					messageFor(last.told, 'main').forEach(message => tab.receive(message))
					await tab.catchUp()
					const fresh = await loaded(world, tab.who, tab.search)
					expectSame(
						tab.shown,
						fresh,
						tab.search,
						`SEED=${SEED} change ${i}, ${kind}: ${tab.search} for ${tab.who ?? 'a visitor'}`,
					)
				}
			}
			logged.mockRestore()
			// Or every one of them was right only because it loaded in full
			const patches = tabs.reduce((sum, tab) => sum + tab.patches, 0)
			if (CHANGES >= 200) expect(patches).toBeGreaterThan(CHANGES / 4)
		},
	)

	// Changes at the same time interleave as the database engine likes, so a seed repeats this one's changes but not their every step
	it(
		'leave them right when some are the tab’s own saves, some overlap, some fail halfway, and patching is turned off',
		{ timeout: 600_000 },
		async () => {
			const { prisma, db } = openDb()
			const fault = failingDb(db)
			const world = await createWorld(prisma, fault.db, random)
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
			const tabs = await openTabs(world)
			const deck = shuffled(world.kinds.filter(kind => kind !== 'board setPublic'))
			const patchesOf = () => tabs.reduce((sum, tab) => sum + tab.patches, 0)
			const seen = { overlapping: 0, failed: 0, saved: 0, patchesWhenOff: 0 }

			for (let i = 1; i <= CHANGES; i++) {
				if (i === Math.floor(CHANGES * 0.8)) {
					vi.mocked(servesPatches).mockReturnValue(false)
					seen.patchesWhenOff = patchesOf()
				}
				const kinds = Array.from({ length: world.chance(0.5) ? AT_ONCE : 1 }, () => deck.next().value)
				const at = `SEED=${SEED} change ${i}, ${kinds.join(' with ')}`
				const isFailing = world.chance(0.4)
				if (isFailing) {
					// All up to date first, so what comes after can only be right by what this one tells
					await settleAll(world, tabs, `${at}, before it`)
					// Mostly the first write done and its answer lost, the one a board is likeliest not to be told of
					fault.failAt(world.chance(0.6) ? 0 : Math.floor(random() * 5), world.chance(0.75))
				}
				const changing = world.together(kinds)
				// Some boards load while the changes are on their way
				if (!isFailing) await Promise.all(tabs.map(tab => tab.goOn()))
				const { told } = await changing
				if (fault.hasFailed()) seen.failed++
				if (kinds.length > 1) seen.overlapping++
				if (isFailing) {
					for (const tab of tabs) {
						messageFor(told, 'main').forEach(message => tab.receive(message))
						await tab.catchUp()
						expectSame(
							tab.shown,
							await loaded(world, tab.who, tab.search),
							tab.search,
							`${at}, failing: ${tab.search} for ${tab.who}`,
						)
					}
					continue
				}

				const saver = world.chance(0.4) ? world.pick(tabs.filter(tab => tab.who === 'ana')) : null
				if (saver) {
					seen.saved++
					const isDropped = world.chance(0.2)
					await saver.save(isDropped)
					// At once, before its own message: what you saved never goes away again
					if (!isDropped) expectSame(saver.shown, await loaded(world, saver.who, saver.search), saver.search, `${at}, saved here`)
				}
				for (const tab of tabs) {
					for (const message of messageFor(told, 'main')) if (message.n === undefined || !world.chance(0.08)) tab.receive(message)
					await tab.goOn()
				}
				if (i % 15 > 0) continue
				await settleAll(world, tabs, at)
			}
			logged.mockRestore()
			vi.mocked(servesPatches).mockReturnValue(true)
			if (CHANGES < 200) return
			expect(Math.min(seen.overlapping, seen.failed, seen.saved), JSON.stringify(seen)).toBeGreaterThan(CHANGES / 10)
			expect(seen.patchesWhenOff).toBeGreaterThan(CHANGES / 10)
			expect(patchesOf(), 'patches after it was turned off').toBe(seen.patchesWhenOff)
		},
	)

	it(
		'leave them right when an iteration ends, whether a tab’s clock or the next change says so',
		{ timeout: 600_000 },
		async () => {
			vi.useFakeTimers({ toFake: ['Date'] })
			const { prisma, db } = openDb()
			const world = await createWorld(prisma, db, random)
			const tabs = await openTabs(world)
			const deck = shuffled(world.kinds.filter(kind => kind !== 'board setPublic'))
			for (let week = 1; week <= 5; week++) {
				const at = `SEED=${SEED} week ${week}`
				for (let i = 0; i < 8; i++) {
					const { told } = await world.change(deck.next().value)
					for (const tab of tabs) messageFor(told, 'main').forEach(message => tab.receive(message))
					for (const tab of tabs) await tab.goOn()
				}
				// Loaded in full just before it ends, so that it is not the 15 minutes that say so
				const { calendar } = tabs[0].shown.project
				const end = iterationStartDate(calendar, iterationNumberAt(calendar, new Date()) + 1).getTime()
				vi.setSystemTime(end - 30_000)
				tabs.forEach(tab => tab.lookAtClock())
				await settleAll(world, tabs, at)

				vi.setSystemTime(end + 30_000)
				for (const tab of tabs.slice(0, 2)) {
					tab.lookAtClock()
					await tab.catchUp()
					expectSame(
						tab.shown,
						await loaded(world, tab.who, tab.search),
						tab.search,
						`${at}, by its clock, for ${tab.who}${tab.search}`,
					)
				}
				await settleAll(world, tabs, `${at}, after the next change`)
			}
			vi.useRealTimers()
		},
	)

	it('leave them right once a change is heard after the database was restored', { timeout: 600_000 }, async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		const { prisma, db } = openDb()
		const world = await createWorld(prisma, db, random)
		const tabs = await openTabs(world)
		const deck = shuffled(world.kinds.filter(kind => kind !== 'board setPublic'))
		for (let round = 1; round <= 40; round++) {
			await db.exec('SAVEPOINT backup')
			const lost = 1 + Math.floor(random() * 4)
			for (let i = 0; i < lost; i++) {
				const { told } = await world.change(deck.next().value)
				for (const tab of tabs) {
					for (const message of messageFor(told, 'main')) if (!world.chance(0.2)) tab.receive(message)
					await tab.goOn()
				}
			}
			for (const tab of tabs) {
				// Or a page opened just then, which heard of nothing
				if (world.chance(0.2)) await tab.open()
				else tab.land()
			}
			await db.exec('ROLLBACK TO backup')
			await db.exec('RELEASE backup')
			vi.setSystemTime(Date.now() + 60_000)
			await settleAll(world, tabs, `SEED=${SEED} round ${round}, ${lost} changes lost to a restore`)
		}
		vi.useRealTimers()
	})
})

const openTabs = (world: World) => {
	const open = async (who: Who, search: string) => new Tab(world, who, search, await loaded(world, who, search))
	return Promise.all([open('ana', ''), open('ana', '?story=5'), open('vic', '?view=mine'), open(null, '')])
}

/** One more change, which every tab hears: whatever went wrong before it has to be right after. */
async function settleAll(world: World, tabs: readonly Tab[], at: string): Promise<void> {
	let messages: LiveMessage[] = []
	// Refused when it is Bo's turn and a change that failed halfway left Bo a viewer
	while (messages.length === 0) messages = messageFor((await world.change('board create')).told, 'main')
	for (const tab of tabs) {
		messages.forEach(message => tab.receive(message))
		await tab.catchUp()
		expectSame(
			tab.shown,
			await loaded(world, tab.who, tab.search),
			tab.search,
			`${at}: ${tab.search} for ${tab.who ?? 'a visitor'}`,
		)
	}
}

type FarDb = ReturnType<typeof createFarDb>['db']

/** The database, where the nth write from now can fail, before it is done or with only its answer lost. */
function failingDb(db: FarDb) {
	let left = -1
	let isAnswerLost = false
	let hasFailed = false
	const failing = (statement: ReturnType<FarDb['prepare']>): ReturnType<FarDb['prepare']> => {
		const lose =
			<Args extends unknown[], T>(run: (...args: Args) => Promise<T>) =>
			async (...args: Args): Promise<T> => {
				if (isAnswerLost) await run(...args)
				throw new Error('D1 is away')
			}
		return {
			bind: (...values) => failing(statement.bind(...values)),
			raw: lose(statement.raw),
			run: lose(statement.run),
			all: lose(statement.all),
			first: lose(statement.first),
		}
	}
	return {
		db: {
			...db,
			prepare: (sql: string) => {
				const isWrite = /^(INSERT|UPDATE|DELETE)/.test(sql) && !sql.includes('BoardChange')
				if (!isWrite || left < 0 || left-- > 0) return db.prepare(sql)
				hasFailed = true
				return failing(db.prepare(sql))
			},
		},
		failAt: (n: number, onlyItsAnswer: boolean) => {
			left = n
			isAnswerLost = onlyItsAnswer
		},
		/** Whether one failed since this was last asked; none does after it. */
		hasFailed: () => {
			const answer = hasFailed
			left = -1
			hasFailed = false
			return answer
		},
	}
}

type World = Awaited<ReturnType<typeof createWorld>>

async function loaded(world: World, who: Who, search: string): Promise<TrackerLoaderData> {
	const board = await world.load('main', who, search)
	if (!board) throw new Error('This person can open the board')
	return board
}

/** A browser tab on the main board that asks for what its board owes, over a bad connection. */
class Tab {
	patches = 0
	private heard = new HeardChanges()
	private coming: LiveMessage[] = []
	private loads: Array<{ order: number; answer: () => Promise<TrackerLoaderData>; board?: TrackerLoaderData }> = []
	private started = 0
	private lastShown = 0

	constructor(
		private world: World,
		readonly who: Who,
		readonly search: string,
		public shown: TrackerLoaderData,
	) {}

	receive(message: LiveMessage): void {
		this.coming.push(message)
		if (this.world.chance(0.1)) this.coming.push(message)
		if (this.world.chance(0.2)) this.coming.reverse()
	}

	/** Some of what is under way happens: a message arrives, a load starts, is answered or is shown. */
	async goOn(): Promise<void> {
		if (this.world.chance(0.8)) this.hearNext()
		if (this.world.chance(0.5)) this.startLoad()
		for (const load of this.loads) if (!load.board && this.world.chance(0.6)) load.board = await load.answer()
		for (const load of this.loads.filter(l => l.board && this.world.chance(0.6))) this.finish(load, this.world.chance(0.1))
	}

	async catchUp(): Promise<void> {
		while (this.coming.length > 0) this.hearNext()
		for (;;) {
			for (const load of [...this.loads]) {
				load.board ??= await load.answer()
				this.finish(load)
			}
			if (!this.startLoad()) return
		}
	}

	/** This tab saved something, and the router reloads its board, unless it drops that load. */
	async save(isDropped: boolean): Promise<void> {
		this.heard.missed()
		if (!this.startLoad()) throw new Error('An own save owes a load')
		const load = this.loads.at(-1)
		if (!load || isDropped) return
		load.board = await load.answer()
		this.finish(load)
	}

	lookAtClock(): void {
		this.heard.isDue(this.shown, iterationNumberAt(this.shown.project.calendar, new Date()))
	}

	/** Loads that were answered are shown. */
	land(): void {
		for (const load of this.loads.filter(l => l.board)) this.finish(load)
	}

	/** The page opened afresh. */
	async open(): Promise<void> {
		this.heard = new HeardChanges()
		this.coming = []
		this.loads = []
		this.shown = await loaded(this.world, this.who, this.search)
	}

	private hearNext(): void {
		const message = this.coming.shift()
		if (message) this.heard.hear(message, this.shown)
	}

	/** As the page's own clientLoader does, but the server answers when the test says so. */
	private startLoad(): boolean {
		const { heard, search, shown, who, world } = this
		if (heard.owedBy(shown) === null) return false
		const { signal } = new AbortController()
		let reach = () => {}
		const reached = new Promise<void>(resolve => (reach = resolve))
		asked.set(signal, async (search, ids) => {
			await reached
			return world.ask('main', who, search, ids)
		})
		let isFull = false
		const loadFully = async () => {
			isFull = true
			await reached
			return loaded(world, who, search)
		}
		const board = loadBoard({ projectId: 'main', search, signal, heard, shown, loadFully, keepDescriptions: () => {} })
		const answer = async () => {
			reach()
			const answered = await board
			if (!isFull) this.patches++
			return answered
		}
		this.loads.push({ order: ++this.started, answer })
		return true
	}

	/** The page shows it, unless a load started later is on screen already or the router dropped it. */
	private finish(load: (typeof this.loads)[number], isDropped = false): void {
		this.loads = this.loads.filter(l => l !== load)
		if (isDropped || !load.board || load.order < this.lastShown) return
		this.lastShown = load.order
		this.shown = load.board
	}
}
