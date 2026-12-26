import type { Prisma, PrismaClient } from '@prisma/client'
import { storedSpelling } from '~/github/comment'
import { openBlocker } from './blockers.server'
import { seesNames, type BoardAccess } from './board-access'
import { readChunks } from './id-chunks'
import { MY_WORK_STATES } from './my-work'
import { firstLetters, looseTerms, nearSwaps, swapTerms, wholeWords, type Replaced } from './near-words'
import { emailInitials, matchesMember, type Called } from './owners'
import { emailName } from './person-name'
import { loadTeam } from './team-names.server'
import { storyIdsForEach } from './pivotal-id.server'
import {
	parseSearch,
	SEARCH_MAX,
	searchTerms,
	type SearchNode,
	type SearchQuery,
	type SearchTerm,
	type TextTerm,
} from './search-query'
import { compareCurrentOrder, comparePosition, CURRENT_COLUMN_STATES, type SETTLED_STATES } from './story-position'
import type { StoryState } from './tracker-db.server'

type Where = Prisma.StoryWhereInput

export interface SearchRow {
	id: string
	number: number
	title: string
	state: StoryState
}

export interface Found {
	/** Open, then accepted, then closed. In each, words in titles come first, then labels, descriptions and comments; then board order */
	rows: SearchRow[]
	total: number
	/** Accepted stories that match too, but were not asked for */
	acceptedToo: number
	/** The same for closed ones */
	closedToo: number
}

/** What a search close to one that found nothing finds. */
export interface NearMatch extends Found {
	/** The search these answer, to show or run as it is */
	query: string
	replaced: Replaced[]
}

export interface SearchPage extends Found {
	/** Stories the whole query names by id; they come first */
	named: string[]
	/** Only when nothing matched and no story anywhere has the word that was swapped; never mixed into rows */
	near: NearMatch | null
}

export type SearchAnswer = ({ ok: true } & SearchPage) | { ok: false; error: string }

export const TOO_MUCH = 'That is too much to search for at once. Use fewer words.'

// D1 fails a statement with about 97 conditions in a row or inside each other, or with 100 bound values
const MAX_VALUES = 80
const MAX_DEPTH = 95
const MAX_IDS = 40
// Each of these reads the project's comments again, so the cost is this many times however many comments there are
const MAX_WORD_SCANS = 8
// D1 fails a LIKE pattern over 50 bytes, and Prisma puts a % at each end
const LIKE_BYTES = 48

const WILD = /[%_]/
// A % or _ is checked in code: for this many words, reading at most this many possible matches, naming at most this many stories
const MAX_LITERAL_WORDS = 2
const MAX_LITERAL_READS = 200
const MAX_LITERAL_IDS = 20
// Each label id is a lookup per story, so more than this are matched by name instead
const MAX_LABEL_IDS = 2
// Past this many accepted or closed matches they are only newest first: ranking them reads each page's rows up to four times
const MAX_RANKED = 1000
// Each word may be one read of every comment to know that no story has it
const MAX_NEAR_WORDS = 4
const MAX_SWAPS = 2
// The newest that share a word's first letters. Comparing them is CPU time, which a Worker has little of
const MAX_NEAR_TITLES = 1000
// What a word in a title mostly follows; LIKE has no word boundary
const BEFORE_WORDS = [' ', '(', '[', '"', "'", '-', '/']

const NOTHING: Where = { id: { in: [] } }
const ROW = { id: true, number: true, title: true, state: true, position: true } as const

const bytes = new TextEncoder()

/** Cuts a long phrase into pieces LIKE takes, each starting inside the last, so text with every piece all but surely has the phrase. */
function likePieces(text: string): string[] {
	const chars = [...text]
	const pieces: string[] = []
	for (let start = 0; ; ) {
		let end = start
		let size = 0
		for (; end < chars.length; end++) {
			size += bytes.encode(chars[end]).length
			if (size > LIKE_BYTES) break
		}
		pieces.push(chars.slice(start, end).join(''))
		if (end >= chars.length) return pieces
		start = Math.max(start + 1, Math.floor((start + end) / 2))
	}
}

/** Text to look for as LIKE patterns: any of the lists, all of its pieces. */
export function likePatterns(text: string): string[][] {
	// LIKE reads % as any text and has no escape here, so it stands for one character, as _ does
	const literal = text.replaceAll('%', '_').replace(/\p{Cs}/gu, '_')
	// LIKE ignores case in ASCII only
	const spellings = /[^\p{ASCII}]/u.test(literal)
		? [literal, literal.toLowerCase(), literal.toUpperCase(), literal.charAt(0).toUpperCase() + literal.slice(1).toLowerCase()]
		: [literal]
	return [...new Set(spellings)].map(likePieces)
}

/** One field holds the text, whatever its case. */
function holds<W>(patterns: string[][], piece: (contains: string) => W): { OR: Array<{ AND: W[] }> } {
	return { OR: patterns.map(pieces => ({ AND: pieces.map(piece) })) }
}

const LETTER = /[\p{L}\p{N}]/u
// Written without spaces, so a word can start anywhere
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u

/** Whether a word in the name starts with this: "ui" is in "UI kit" and not in "build". */
export function startsWord(name: string, text: string): boolean {
	const within = name.toLowerCase()
	const wanted = text.toLowerCase()
	for (let at = within.indexOf(wanted); at !== -1; at = within.indexOf(wanted, at + 1)) {
		if (at === 0 || !LETTER.test(within[at - 1]) || !LETTER.test(wanted[0]) || UNSPACED.test(wanted[0])) return true
	}
	return false
}

export interface Searcher {
	access: BoardAccess
	/** null when signed out */
	userId: string | null
}

type Account = { id: string; email: string }

/** Everyone who owns a story here and, for the team, who asked for one. Reads every story, so only when a search needs it. */
async function peopleOnStories(prisma: PrismaClient, projectId: string, access: BoardAccess): Promise<Account[]> {
	const [owners, requesters] = await Promise.all([
		prisma.storyOwner.groupBy({ by: ['userId'], where: { story: { projectId } } }),
		seesNames(access) ? prisma.story.groupBy({ by: ['requestedById'], where: { projectId } }) : [],
	])
	const ids = new Set([...owners.map(o => o.userId), ...requesters.flatMap(r => r.requestedById ?? [])])
	return readChunks([...ids], chunk => prisma.user.findMany({ where: { id: { in: chunk } }, select: { id: true, email: true } }))
}

/** By what the board calls them, or by their email as before they chose a name. */
export function isPersonNamed(email: string, shown: Called, name: string): boolean {
	return (
		shown.initials === name.toUpperCase() ||
		matchesMember(name, email) ||
		startsWord(emailName(email), name) ||
		startsWord(shown.name, name)
	)
}

/** The user ids a name in a search stands for. The public sees only owners' initials, so only those find anyone. */
async function findPeople(
	prisma: PrismaClient,
	projectId: string,
	{ access, userId }: Searcher,
	typed: readonly string[],
): Promise<Map<string, string[]>> {
	const idsOf = (people: Account[], matches: (person: Account) => boolean) => people.filter(matches).map(p => p.id)
	const others = typed.filter(name => !isMe(name))
	const mine = typed.filter(isMe).map((name): [string, string[]] => [name, seesNames(access) && userId !== null ? [userId] : []])
	if (others.length === 0) return new Map(mine)

	if (!seesNames(access)) {
		const people = await peopleOnStories(prisma, projectId, access)
		return new Map([
			...mine,
			...others.map((name): [string, string[]] => [name, idsOf(people, p => emailInitials(p.email) === name.toUpperCase())]),
		])
	}
	const [names, members] = await Promise.all([
		loadTeam(prisma, projectId),
		prisma.projectMember.findMany({ where: { projectId }, select: { user: { select: { id: true, email: true } } } }),
	])
	const isNamed = (name: string) => (person: Account) =>
		person.id === name || isPersonNamed(person.email, names.call(person), name)
	const team = members.map(m => m.user)
	// Someone who left still owns what they finished
	const former = others.every(name => team.some(isNamed(name))) ? [] : await peopleOnStories(prisma, projectId, access)
	return new Map([
		...mine,
		...others.map((name): [string, string[]] => {
			const current = idsOf(team, isNamed(name))
			return [name, current.length > 0 ? current : idsOf(former, isNamed(name))]
		}),
	])
}

const isMe = (name: string) => name === '' || name.toLowerCase() === 'me'

// How far into a story a search looks, each place added to those before it. Results are ranked by the first that is enough
const REACHES = ['title', 'label', 'description', 'comment'] as const
type Reach = (typeof REACHES)[number]
const reaches = (reach: Reach, place: Reach) => REACHES.indexOf(reach) >= REACHES.indexOf(place)

/** What the terms' names stand for in this project. */
interface Names {
	labels: Array<{ id: string; name: string; isEpic: boolean }>
	people: Map<string, string[]>
	/** Story ids by the id searched for */
	stories: Map<string, string[]>
	/** The stories whose text really has a % or _, by term; one left out matches any character there */
	literal: Map<SearchTerm, (reach: Reach) => Where>
}

/** Text and where to look for it; story is its title or description. */
interface Words {
	text: string
	in: TextTerm['in'] | 'story'
}

const contains = (within: string, text: string) => within.toLowerCase().includes(text.toLowerCase())

/** Comments with the text that this searcher may read: the public isn't told what a commit or pull request said. */
function whereComment(text: string, access: BoardAccess): Prisma.CommentWhereInput {
	const has = (spelling: string) =>
		holds(likePatterns(spelling), (contains): Prisma.CommentWhereInput => ({ content: { contains } }))
	if (!seesNames(access)) return { ...has(text), githubLogin: null }
	const stored = storedSpelling(text)
	// GitHub's comments keep code names like round_tax escaped, as round\_tax
	return stored === text ? has(text) : { OR: [has(text), { AND: [{ githubLogin: { not: null } }, has(stored)] }] }
}

/** Whether the comment has the text, as typed or as GitHub's comments store it. */
const commentHas = (comment: { content: string; githubLogin: string | null }, text: string) =>
	contains(comment.content, text) || (comment.githubLogin !== null && contains(comment.content, storedSpelling(text)))

/** The term in a story's own words, as far as LIKE can tell. */
function whereWords(term: Words, access: BoardAccess, reach: Reach = 'comment'): Where[] {
	const patterns = likePatterns(term.text)
	const words: Where[] = [holds(patterns, (contains): Where => ({ title: { contains } }))]
	if (term.in !== 'title' && reaches(reach, 'description'))
		words.push(holds(patterns, (contains): Where => ({ description: { contains } })))
	if (term.in === 'anywhere' && reaches(reach, 'comment')) words.push({ comments: { some: whereComment(term.text, access) } })
	return words
}

/** LIKE can't tell a % or _ from any other character, so this reads what it finds; null when that is too many stories. */
async function whereLiteral(
	prisma: PrismaClient,
	projectId: string,
	term: Words,
	access: BoardAccess,
): Promise<((reach: Reach) => Where) | null> {
	const words = whereWords(term, access)
	const anywhere = term.in === 'anywhere'
	const take = MAX_LITERAL_READS + 1
	// The whole search is then too much as well, and says so
	if (isTooMuch(words)) return null
	const [stories, comments] = await Promise.all([
		prisma.story.findMany({
			where: { projectId, OR: words.slice(0, 2) },
			select: { id: true, title: true, description: true },
			take,
		}),
		anywhere
			? prisma.comment.findMany({
					where: {
						story: { projectId },
						...whereComment(term.text, access),
					},
					select: { storyId: true, content: true, githubLogin: true },
					take,
				})
			: [],
	])
	if (stories.length === take || comments.length === take) return null
	const inTitle = stories.filter(s => contains(s.title, term.text)).map(s => s.id)
	const inDescription = term.in === 'title' ? [] : stories.filter(s => contains(s.description, term.text)).map(s => s.id)
	const inComments = comments.filter(c => commentHas(c, term.text)).map(c => c.storyId)
	const possible = new Set([...stories.map(s => s.id), ...comments.map(c => c.storyId)])
	const whereIn = (reach: Reach): Where | null => {
		const real = new Set([
			...inTitle,
			...(reaches(reach, 'description') ? inDescription : []),
			...(reaches(reach, 'comment') ? inComments : []),
		])
		if (real.size <= MAX_LITERAL_IDS) return { id: { in: [...real] } }
		const near = [...possible].filter(id => !real.has(id))
		return near.length <= MAX_LITERAL_IDS ? { AND: [{ OR: whereWords(term, access, reach) }, { id: { notIn: near } }] } : null
	}
	const everywhere = whereIn('comment')
	// The place may take any character for the % or _; the story must still really have it somewhere
	const roughly = (reach: Reach): Where => ({ AND: [everywhere ?? NOTHING, { OR: whereWords(term, access, reach) }] })
	return everywhere && (reach => (reach === 'comment' ? everywhere : (whereIn(reach) ?? roughly(reach))))
}

/** Stories with the text in their title or description, for the `search` filter of MCP and REST, whose callers are on the project. */
export async function whereStoryHas(prisma: PrismaClient, projectId: string, text: string): Promise<Where[]> {
	const words: Words = { text, in: 'story' }
	const literal = WILD.test(text) ? await whereLiteral(prisma, projectId, words, 'viewer') : null
	return literal ? [literal('comment')] : whereWords(words, 'viewer')
}

async function lookUpNames(prisma: PrismaClient, projectId: string, who: Searcher, query: SearchQuery): Promise<Names> {
	const terms = searchTerms(query.root).map(({ term }) => term)
	const people = terms.flatMap(t => (t.kind === 'owner' || t.kind === 'requester' || t.kind === 'mywork' ? [t.value] : []))
	const ids = idsIn(query)
	const wild = terms.filter((t): t is TextTerm => t.kind === 'text' && WILD.test(t.text)).slice(0, MAX_LITERAL_WORDS)
	const [labels, epics, found, stories, literal] = await Promise.all([
		terms.some(t => t.kind === 'label' || t.kind === 'epic' || (t.kind === 'text' && t.in === 'anywhere'))
			? prisma.label.findMany({ where: { projectId }, select: { id: true, name: true } })
			: [],
		terms.some(t => t.kind === 'epic') ? prisma.epic.findMany({ where: { projectId }, select: { labelId: true } }) : [],
		findPeople(prisma, projectId, who, [...new Set(people)]),
		ids.length === 0 ? new Map<string, string[]>() : storyIdsForEach(prisma, projectId, ids),
		Promise.all(wild.map(async term => ({ term, where: await whereLiteral(prisma, projectId, term, who.access) }))),
	])
	const epicLabels = new Set(epics.map(e => e.labelId))
	return {
		labels: labels.map(l => ({ ...l, isEpic: epicLabels.has(l.id) })),
		people: found,
		stories,
		literal: new Map(literal.flatMap(({ term, where }) => (where ? [[term, where]] : []))),
	}
}

/** Stories with a label whose name has the text, as Pivotal's plain words found; null when no label does. */
function whereLabelled({ labels }: Names, text: string): Where | null {
	const ids = labels.filter(l => contains(l.name, text)).map(l => l.id)
	if (ids.length === 0) return null
	// LIKE can't tell a % or _ from another character
	if (ids.length <= MAX_LABEL_IDS || WILD.test(text)) return { labels: { some: { labelId: { in: ids } } } }
	return {
		labels: { some: { label: holds(likePatterns(text), (contains): Prisma.LabelWhereInput => ({ name: { contains } })) } },
	}
}

const idsIn = (query: SearchQuery): string[] => [
	...new Set([
		...(query.id === null ? [] : [query.id]),
		...searchTerms(query.root).flatMap(({ term }) => (term.kind === 'id' ? term.ids : [])),
	]),
]

function whereTerm(term: SearchTerm, names: Names, projectId: string, access: BoardAccess, reach: Reach = 'comment'): Where {
	switch (term.kind) {
		case 'text': {
			const literal = names.literal.get(term)
			const words = literal ? [literal(reach)] : whereWords(term, access, reach)
			const labelled = term.in === 'title' || !reaches(reach, 'label') ? null : whereLabelled(names, term.text)
			// After the story's own text, which most often has it, and before its comments, which cost the most to read
			return { OR: labelled ? [...words.slice(0, 2), labelled, ...words.slice(2)] : words }
		}
		case 'label':
		case 'epic': {
			const ids = names.labels.filter(l => (l.isEpic || term.kind === 'label') && startsWord(l.name, term.value)).map(l => l.id)
			return ids.length === 0 ? NOTHING : { labels: { some: { labelId: { in: ids } } } }
		}
		case 'owner':
		case 'mywork': {
			const owned: Where = { owners: { some: { userId: { in: names.people.get(term.value) ?? [] } } } }
			return term.kind === 'owner' ? owned : { AND: [owned, { state: { in: [...MY_WORK_STATES] } }] }
		}
		case 'requester':
			// The public is never told who asked. Not null too, or excluding someone would drop stories nobody asked for
			return seesNames(access)
				? { AND: [{ requestedById: { not: null } }, { requestedById: { in: names.people.get(term.value) ?? [] } }] }
				: NOTHING
		case 'state':
			return { state: { in: term.states } }
		case 'type':
			return { type: { in: term.types } }
		case 'id':
			return { id: { in: term.ids.flatMap(id => names.stories.get(id) ?? []) } }
		case 'has':
			switch (term.what) {
				case 'label':
					return { labels: { some: {} } }
				case 'epic':
					return { labels: { some: { label: { projectId, epic: { isNot: null } } } } }
				case 'owner':
					return { owners: { some: {} } }
				case 'requester':
					return seesNames(access) ? { requestedById: { not: null } } : NOTHING
				case 'blocker':
					return { OR: [{ blockedReason: { not: null } }, { blockedBy: { some: openBlocker(projectId) } }] }
				case 'comment':
					return { comments: { some: {} } }
			}
	}
}

function whereNode(node: SearchNode, term: (term: SearchTerm) => Where): Where {
	switch (node.kind) {
		case 'and':
			return { AND: node.nodes.map(n => whereNode(n, term)) }
		case 'or':
			return { OR: node.nodes.map(n => whereNode(n, term)) }
		case 'not':
			return { NOT: whereNode(node.node, term) }
		default:
			return term(node)
	}
}

/** How many values and conditions a filter has, near enough; an empty list or filter is still a condition. */
function sizeOf(where: unknown): number {
	const parts: unknown[] = typeof where === 'object' && where !== null ? Object.values(where) : []
	return parts.length === 0 ? 1 : parts.reduce((sum: number, part) => sum + sizeOf(part), 0)
}

/** How deep its conditions nest once they are SQL, where a list of them nests too; never less than it is. */
function depthOf(where: unknown): number {
	const parts: unknown[] = typeof where === 'object' && where !== null ? Object.values(where) : []
	const conditions = parts.filter(part => typeof part === 'object' && part !== null)
	return parts.length === 0 ? 0 : Math.max(1, conditions.length) + Math.max(0, ...conditions.map(depthOf))
}

/** More than D1 takes in one statement. */
export const isTooMuch = (where: Where | Where[]): boolean => sizeOf(where) > MAX_VALUES || depthOf(where) > MAX_DEPTH

/** Words in an OR or excluded; the rest stop at the first a story lacks. */
function wordScans(node: SearchNode | null, alone = false): number {
	if (node === null) return 0
	if (node.kind === 'and' || node.kind === 'or')
		return node.nodes.reduce((sum, n) => sum + wordScans(n, alone || node.kind === 'or'), 0)
	if (node.kind === 'not') return wordScans(node.node, true)
	return alone && node.kind === 'text' ? 1 : 0
}

/** The places worth ranking by, short of everywhere: none for a search of only keywords, exclusions or title words. */
function rankedReaches(query: SearchQuery, names: Names): Reach[] {
	const words = searchTerms(query.root).flatMap(({ term, negated }) =>
		term.kind === 'text' && term.in === 'anywhere' && !negated ? [term.text] : [],
	)
	if (words.length === 0) return []
	return words.some(word => whereLabelled(names, word)) ? ['title', 'label', 'description'] : ['title', 'description']
}

type Settled = (typeof SETTLED_STATES)[number]

/** Every term must match and one of them rules this state out, so there are none to count. */
const rulesOut = (root: SearchNode | null, state: Settled): boolean =>
	(root?.kind === 'and' ? root.nodes : [root]).some(
		term => term?.kind === 'mywork' || (term?.kind === 'state' && !term.states.includes(state)),
	)

const NEWEST_FIRST: Record<Settled, Prisma.StoryOrderByWithRelationInput[]> = {
	accepted: [{ acceptedAt: 'desc' }, { number: 'desc' }],
	closed: [{ updatedAt: 'desc' }, { number: 'desc' }],
}

interface SearchOptions {
	filter?: Where
	state?: StoryState
	limit: number
	offset?: number
	/** Titles that go before others with an equally good match */
	isFirst?: (title: string) => boolean
}

/** One page of the stories in a project that match a search, for the board, MCP and REST; the caller has checked access. */
export async function searchStories(
	prisma: PrismaClient,
	projectId: string,
	text: string,
	who: Searcher,
	{ nearLimit = 0, ...options }: SearchOptions & { nearLimit?: number },
): Promise<SearchAnswer> {
	const query = parseSearch(text)
	const found = await findStories(prisma, projectId, query, who, options)
	if (!found.ok) return found
	const { names, ...page } = found
	const isEmpty = page.total + page.acceptedToo + page.closedToo === 0
	const near =
		isEmpty && names && nearLimit > 0
			? await findNear(prisma, projectId, query, names, who, { ...options, limit: nearLimit, offset: 0 })
			: null
	return { ...page, near }
}

/** The same search with a word no story has swapped for one near it, from the title of a story the search would list. */
async function findNear(
	prisma: PrismaClient,
	projectId: string,
	query: SearchQuery,
	names: Names,
	who: Searcher,
	options: SearchOptions,
): Promise<NearMatch | null> {
	const loose = looseTerms(query)
	const words = new Map(loose.map(term => [term.text, term]))
	if (query.root === null || words.size === 0 || words.size > MAX_NEAR_WORDS) return null
	const { filter, state } = options
	const whereReal = (term: SearchTerm) => whereTerm(term, names, projectId, who.access)
	// A word any story has, accepted, closed and filtered out ones too, is right. One word by itself was just looked for in them all
	const isAlone = query.root === loose[0] && filter === undefined && state === undefined
	const stories = isAlone
		? [null]
		: await Promise.all(
				[...words.values()].map(term =>
					prisma.story.findFirst({ where: { AND: [{ projectId }, whereReal(term)] }, select: { id: true } }),
				),
			)
	const unknown = [...words.keys()].filter((_, i) => stories[i] === null)
	if (unknown.length === 0 || unknown.length > MAX_SWAPS) return null
	const swapped = loose.filter(term => unknown.includes(term.text))

	const states: StoryState[] = [...CURRENT_COLUMN_STATES, 'unscheduled']
	if (query.includeDone) states.push('accepted')
	if (query.includeClosed) states.push('closed')
	const like = (term: TextTerm): Where =>
		holds(
			likePatterns(firstLetters(term.text)),
			(start): Where => ({
				OR: [{ title: { startsWith: start } }, ...BEFORE_WORDS.map(before => ({ title: { contains: before + start } }))],
			}),
		)
	const listed: Where[] = [
		{ projectId, state: state ?? { in: states } },
		filter ?? {},
		whereNode(query.root, term => (term.kind === 'text' && swapped.includes(term) ? like(term) : whereReal(term))),
	]
	if (isTooMuch(listed)) return null
	const titles = await prisma.story.findMany({
		where: { AND: listed },
		select: { title: true },
		orderBy: { number: 'desc' },
		take: MAX_NEAR_TITLES,
	})
	const replaced = nearSwaps(
		unknown,
		titles.map(({ title }) => title),
	)
	if (replaced.length === 0) return null
	const searched = swapTerms(query, swapped, replaced)
	if (searched.length > SEARCH_MAX) return null
	// A guess at "date" is a poor one if all it shows first is "update"
	const isFirst = wholeWords(replaced.map(swap => swap.searched))
	const found = await findStories(prisma, projectId, parseSearch(searched), who, { ...options, isFirst })
	if (!found.ok || found.total === 0) return null
	const { rows, total, acceptedToo, closedToo } = found
	return { query: searched, replaced, rows, total, acceptedToo, closedToo }
}

type Page = { ok: true; names: Names | null } & Omit<SearchPage, 'near'>

async function findStories(
	prisma: PrismaClient,
	projectId: string,
	query: SearchQuery,
	who: Searcher,
	{ filter = {}, state, limit, offset = 0, isFirst }: SearchOptions,
): Promise<Page | { ok: false; error: string }> {
	if (query.root === null && !query.includeDone)
		return { ok: true, rows: [], total: 0, named: [], acceptedToo: 0, closedToo: 0, names: null }
	if (idsIn(query).length > MAX_IDS || wordScans(query.root) > MAX_WORD_SCANS) return { ok: false, error: TOO_MUCH }
	const names = await lookUpNames(prisma, projectId, who, query)

	const base: Where[] = [{ projectId }, filter, { state }]
	const lead = query.id === null ? [] : (names.stories.get(query.id) ?? [])
	const excluded = new Set(searchTerms(query.root).flatMap(({ term, negated }) => (negated ? [term] : [])))
	const matchesIn = (reach: Reach, excludedIn: Reach): Where[] => [
		...base,
		{ id: { notIn: lead } },
		query.root === null
			? {}
			: whereNode(query.root, term => whereTerm(term, names, projectId, who.access, excluded.has(term) ? excludedIn : reach)),
	]
	const matches = matchesIn('comment', 'comment')
	// An id finds its story accepted, closed or not; others in those states only when asked for
	const asked: Record<Settled, boolean> = {
		accepted: query.includeDone || state === 'accepted',
		closed: query.includeClosed || state === 'closed',
	}
	const byId = searchTerms(query.root).flatMap(({ term, negated }) =>
		term.kind === 'id' && !negated ? term.ids.flatMap(id => names.stories.get(id) ?? []) : [],
	)
	const isTooLong = (where: Where[]) => isTooMuch([...where, { state: 'accepted' }, { id: { in: byId } }])
	// The largest statement below names the ids a second time
	if (isTooLong(matches)) return { ok: false, error: TOO_MUCH }
	// A % or _ can make one of these the longer; without it the ranking is only coarser
	const ranked = rankedReaches(query, names).filter(reach => !isTooLong(matchesIn(reach, 'comment')))

	const shownWhere = (settled: Settled, where: Where[]): Where | null =>
		asked[settled]
			? { AND: [...where, { state: settled }] }
			: byId.length > 0
				? { AND: [...where, { state: settled }, { id: { in: byId } }] }
				: null
	const count = (where: Where | null) => (where ? prisma.story.count({ where }) : 0)
	const countUnasked = (settled: Settled) =>
		asked[settled] || state !== undefined || rulesOut(query.root, settled)
			? 0
			: count({ AND: [...matches, { state: settled }, { id: { notIn: byId } }] })
	const openWhere = (where: Where[]): Where => ({ AND: [...where, { state: { in: [...CURRENT_COLUMN_STATES, 'unscheduled'] } }] })
	const [leadRows, open, acceptedTotal, closedTotal, acceptedToo, closedToo, ...openByReach] = await Promise.all([
		lead.length === 0 ? [] : prisma.story.findMany({ where: { AND: [...base, { id: { in: lead } }] }, select: ROW }),
		prisma.story.findMany({ where: openWhere(matches), select: ROW }),
		count(shownWhere('accepted', matches)),
		count(shownWhere('closed', matches)),
		countUnasked('accepted'),
		countUnasked('closed'),
		// These only rank what was found, so an excluded word needn't be looked for in the comments again
		...ranked.map(reach => prisma.story.findMany({ where: openWhere(matchesIn(reach, reach)), select: { id: true } })),
	])
	const rowsOf = (stories: typeof open) => stories.map(s => ({ ...s, state: s.state as StoryState }))
	const openRows = rowsOf(open)
	const ranks = openByReach.map(stories => new Set(stories.map(s => s.id)))
	const rankOf = new Map(
		openRows.map(({ id }) => {
			const rank = ranks.findIndex(ids => ids.has(id))
			return [id, rank === -1 ? ranks.length : rank]
		}),
	)
	// Sorting keeps the order of equals
	const firstOnes = <T extends { title: string }>(stories: T[]): T[] =>
		isFirst ? [...stories].sort((a, b) => Number(isFirst(b.title)) - Number(isFirst(a.title))) : stories
	const inBoardOrder = firstOnes([
		...openRows.filter(s => s.state !== 'unscheduled').sort(compareCurrentOrder),
		...openRows.filter(s => s.state === 'unscheduled').sort(comparePosition),
	])
	const head = [
		...rowsOf(leadRows).sort((a, b) => lead.indexOf(a.id) - lead.indexOf(b.id)),
		...inBoardOrder.sort((a, b) => (rankOf.get(a.id) ?? 0) - (rankOf.get(b.id) ?? 0)),
	]
	// Where each kind starts is known from the counts, so their pages are read together
	const pageOf = async (settled: Settled, before: number, total: number): Promise<typeof open> => {
		const where = shownWhere(settled, matches)
		const skip = Math.max(0, offset - before)
		const take = Math.min(offset + limit - before, total) - skip
		if (!where || take <= 0) return []
		const orderBy = NEWEST_FIRST[settled]
		if (ranked.length === 0 || total > MAX_RANKED) return prisma.story.findMany({ where, select: ROW, orderBy, skip, take })
		// The first of each reach are enough: one that gives fewer than this has given all it has. An excluded word is looked
		// for everywhere here, or its stories would be listed
		const byReach = await Promise.all(
			[...ranked.map(reach => matchesIn(reach, 'comment')), matches].map(async reach => {
				const found = shownWhere(settled, reach)
				if (!found) return []
				// All of them when some go first, which can be any
				return firstOnes(await prisma.story.findMany({ where: found, select: ROW, orderBy, take: isFirst ? total : skip + take }))
			}),
		)
		// A Map keeps the place each story was first found in
		return [...new Map(byReach.flat().map(story => [story.id, story])).values()].slice(skip, skip + take)
	}
	const [accepted, closed] = await Promise.all([
		pageOf('accepted', head.length, acceptedTotal),
		pageOf('closed', head.length + acceptedTotal, closedTotal),
	])
	const page = [...head.slice(offset, offset + limit), ...rowsOf(accepted), ...rowsOf(closed)]
	return {
		ok: true,
		rows: page.map(({ id, number, title, state }) => ({ id, number, title, state })),
		total: head.length + acceptedTotal + closedTotal,
		named: leadRows.map(s => s.id),
		acceptedToo,
		closedToo,
		names,
	}
}
