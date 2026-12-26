import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { amongClosed, isSearch } from '~/utils/search-query'
import { storyLink } from '~/utils/story-link'
import type { ProjectName } from '~/routes/tracker.names'
import type { SearchRow } from '~/utils/story-search.server'
import type { BoardViewer } from './BoardAccess'
import type { BoardSearch } from './BoardSearch'
import type { FoundStories } from '~/routes/tracker.$projectId_.search'
import type { Command } from './CommandList'
import { countOf, guessed, placeOf, startsWords, storyActions, type CommandRow, type CommandSection } from './command-rows'
import { searchExamples } from './SearchHelp'
import type { Label, Story } from './types'

/** The rest are on the results page, one step away. */
const SHOWN = 6
const PROJECTS_SHOWN = 5

export interface CommandDeps {
	viewer: BoardViewer
	search: BoardSearch
	/** The box has the focus, on a screen with room for a list */
	isOpen: boolean
	onOpen: (isOpen: boolean) => void
	labels: readonly Label[]
	/** The story the keyboard was on when the box was opened */
	aimed: Story | null
	canMove: boolean
	/** Its card is asking why it was rejected */
	isRejecting: boolean
	loaded: ReadonlyMap<string, Story>
	currentNumbers: ReadonlySet<number>
	openStory: (story: SearchRow) => void
	/** The person's other projects, the last changed first */
	projects: readonly ProjectName[]
	/** The one on its way */
	openingProject: string | null
	openProject: (id: string) => void
	/** Presses the button on the story's card */
	press: (storyId: string, button: string) => void
	move: (storyId: string) => void
	copy: (text: string, said: string) => void
	/** null for someone who can't */
	addStory: (() => void) | null
	showShortcuts: () => void
	showSearches: () => void
	/** Shows the whole results page for this search */
	showAll: (query: string) => void
}

/** What the list under the search box holds: with nothing typed what can be done now, else what was found. */
export function useCommandList(deps: CommandDeps, inputRef: RefObject<HTMLInputElement | null>): Command {
	const { search, isOpen, labels, aimed, canMove, isRejecting, loaded, currentNumbers } = deps
	const { readOnly, onTeam, pointValues, estimateBugsAndChores } = deps.viewer
	const typed = search.text.trim()
	// undefined until someone chooses, so the first story found is lit by itself
	const [picked, setPicked] = useState<string | null | undefined>(undefined)
	const [pickedFor, setPickedFor] = useState(typed)
	if (pickedFor !== typed) {
		setPickedFor(typed)
		setPicked(undefined)
	}
	/** Enter came before the answer to this; old is a failed one it asked again for */
	const [waiting, setWaiting] = useState<{ text: string; old: FoundStories | null } | null>(null)

	const doOn = (story: Story, { id, button }: { id: string; button?: string }) => {
		const name = `TR-${story.number}`
		if (button) deps.press(story.id, button)
		else if (id === 'move') deps.move(story.id)
		else if (id === 'copy') deps.copy(name, `Copied ${name}`)
		else deps.copy(storyLink(window.location.href, story.number), `Copied the link to ${name}`)
	}
	const onStory: CommandRow[] = aimed
		? storyActions(aimed, { readOnly, pointValues, estimateBugsAndChores, canMove, isRejecting }).map(action => ({
				id: `${action.id}-${aimed.id}`,
				label: action.label,
				keys: action.keys,
				run: () => doOn(aimed, action),
			}))
		: []
	const aimedAt = aimed ? `TR-${aimed.number} ${aimed.title}` : ''
	const { addStory } = deps
	const onBoard: CommandRow[] = [
		...(addStory ? [{ id: 'add', label: 'Add a story', keys: ['a'], run: addStory }] : []),
		{ id: 'shortcuts', label: 'Keyboard shortcuts', keys: ['?'], run: deps.showShortcuts },
	]
	const allSearches: CommandRow = { id: 'searches', label: 'All searches', isQuiet: true, run: deps.showSearches }

	const projectRows = deps.projects
		.filter(({ name }) => typed === '' || name.toLowerCase().includes(typed.toLowerCase()) || startsWords(name, typed))
		.slice(0, PROJECTS_SHOWN)
		.map(({ id, name }) => ({
			id: `project-${id}`,
			label: name,
			aside: deps.openingProject === id ? 'Opening' : 'Project',
			run: () => deps.openProject(id),
		}))
	const projects: CommandSection[] = projectRows.length > 0 ? [{ id: 'projects', name: 'Projects', rows: projectRows }] : []

	const sections: CommandSection[] = []
	let note: ReactNode = null
	let status = ''
	let isStale = false
	let first: CommandRow | null = null
	const { answer, previous } = search
	if (typed === '') {
		if (onStory.length > 0) sections.push({ id: 'story', name: aimedAt, heading: aimedAt, rows: onStory })
		else {
			sections.push({
				id: 'examples',
				name: 'Example searches',
				rows: searchExamples(labels, onTeam).map(({ type, finds }) => ({
					id: `example-${type}`,
					label: type,
					aside: finds,
					run: () => search.run(type),
				})),
			})
			if (addStory) sections.push({ id: 'board', name: 'Board', rows: onBoard.filter(row => row.id === 'add') })
		}
		sections.push(...projects, { id: 'more', name: 'More', rows: [allSearches] })
	} else {
		// The page behind shows them already
		if (search.query === null) {
			const found = answer && 'rows' in answer ? answer : null
			const shown = found ?? (answer === null && previous && 'rows' in previous ? previous : null)
			isStale = found === null
			const near = shown?.near && shown.near.rows.length > 0 ? shown.near : null
			const { rows, total, acceptedToo, closedToo = 0, query } = near ?? { ...(shown ?? NOTHING), query: shown?.query ?? typed }
			const stories = rows.slice(0, SHOWN).map((row): CommandRow => {
				const live = loaded.get(row.id)
				const story = live ? { ...row, title: live.title, state: live.state } : row
				return {
					id: row.id,
					label: story.title,
					aside: placeOf(story, currentNumbers),
					story: { number: row.number, type: live?.type ?? null },
					run: () => deps.openStory(story),
				}
			})
			const all = (id: string, label: string, search: string): CommandRow => ({
				id,
				label,
				isQuiet: true,
				run: () => deps.showAll(search),
			})
			if (total > 1) stories.push(all('all', `All ${countOf(total)}`, query))
			if (acceptedToo > 0) stories.push(all('accepted', countOf(acceptedToo, 'accepted'), `includedone:true ${query}`))
			if (closedToo > 0) stories.push(all('closed', countOf(closedToo, 'closed'), amongClosed(query)))
			if (stories.length > 0) sections.push({ id: 'stories', name: 'Stories', rows: stories })
			// A guess is never what Enter opens unasked
			if (found && !near && total > 0) first = stories[0]

			if (found && near) {
				const swap = guessed(near.replaced)
				status = `Nothing for ${swap.typed}. Showing ${swap.searched}.`
				note = (
					<>
						Nothing for {swap.typed}. Showing <span className='text-slate-100'>{swap.searched}</span>.
					</>
				)
			}
			if (answer && 'error' in answer) {
				status = answer.error
				note = <span className='text-red-300'>{answer.error}</span>
			} else if (found && stories.length === 0) {
				status = `No stories match ${typed}`
				note = (
					<>
						No stories match <span className='text-slate-100'>{typed}</span>
					</>
				)
			} else if (found && !near) status = countOf(total)
			else if (!shown && search.isSearching) note = <span className='save-mark-saving'>Searching</span>
		}
		const actions = [
			...onStory.map(row => ({ ...row, about: row.id.startsWith('copy-') ? aimed?.title : aimedAt })),
			...onBoard,
		].filter(row => startsWords(row.label, typed))
		if (actions.length > 0) sections.push({ id: 'actions', name: 'Actions', rows: actions })
		sections.push(...projects)
	}

	const rows = sections.flatMap(section => (isStale && section.id === 'stories' ? [] : section.rows))
	// Only a story is lit by itself; an action has to be chosen
	const active = picked === undefined ? first : (rows.find(row => row.id === picked) ?? null)

	const showPage = () => {
		search.submit()
		deps.onOpen(false)
	}
	const submit = () => {
		if (isOpen && active) return active.run()
		if (typed === '') return
		if (search.query === null && isSearch(typed) && (answer === null || 'error' in answer)) {
			setWaiting({ text: typed, old: answer })
			return search.lookNow()
		}
		showPage()
	}
	useEffect(() => {
		if (!waiting) return
		if (!isOpen || typed !== waiting.text) return setWaiting(null)
		if (answer === null || answer === waiting.old) return
		setWaiting(null)
		if ('error' in answer) return
		const { text } = waiting
		const open = first?.run ?? showPage
		// Opening draws at once, which React can't do while it is still in this effect
		queueMicrotask(() => {
			const box = inputRef.current
			if (box?.value.trim() === text && document.activeElement === box) open()
		})
	})
	return {
		isOpen: isOpen && (sections.length > 0 || note !== null),
		sections,
		note,
		status,
		isStale,
		active,
		open: () => deps.onOpen(true),
		submit,
		choose: row => {
			// The list can stay up after it, as while another project opens
			setWaiting(null)
			row.run()
		},
		step: by => {
			if (rows.length === 0) return
			const at = active ? rows.indexOf(active) : by === 1 ? -1 : 0
			setPicked(rows[(at + by + rows.length) % rows.length].id)
			setWaiting(null)
		},
	}
}

const NOTHING = { rows: [], total: 0, acceptedToo: 0, closedToo: 0, near: null }
