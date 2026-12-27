import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { FoundStories } from '~/routes/tracker.$projectId_.search'
import type { SearchRow } from '~/utils/story-search.server'
import { SearchResults } from './BoardSearch'

const nothing = () => undefined
const row: SearchRow = { id: 'a', number: 5, title: 'Email the receipt', state: 'unscheduled' }
const none = { rows: [], total: 0, named: [], acceptedToo: 0, closedToo: 0 }

function page(query: string, answer: FoundStories): string {
	const html = renderToStaticMarkup(
		<SearchResults
			search={{
				text: query,
				type: nothing,
				submit: nothing,
				lookNow: nothing,
				run: nothing,
				showAll: nothing,
				clear: nothing,
				query,
				isSearching: true,
				answer,
				previous: null,
				opened: { current: null },
			}}
			query={query}
			loaded={new Map()}
			currentNumbers={new Set()}
			onOpen={nothing}
			onIncludeDone={nothing}
			onOnlyClosed={nothing}
			onHelp={nothing}
		/>,
	)
	return html.replace(/<[^>]+>/g, '')
}

describe('SearchResults', () => {
	it('says what it guessed, and why a guess is there by the search that found it', () => {
		const replaced = [{ typed: 'recipt', searched: 'receipt' }]
		const near = { ...none, rows: [row], total: 1, query: 'receipt', replaced }
		const text = page('recipt', { query: 'recipt', ...none, near })
		expect(text).toContain('Nothing for recipt. Showing receipt.')
		// Its title has the word searched for, so there is nothing to explain
		expect(text).toContain('In the Icebox')
		expect(text).not.toContain('found outside')
	})

	it('finds nothing without a guess, also from a server that does not send one', () => {
		expect(page('recipt', { query: 'recipt', ...none, near: null })).toContain('No stories match recipt')
		expect(page('recipt', { query: 'recipt', ...none })).toContain('No stories match recipt')
	})
})
