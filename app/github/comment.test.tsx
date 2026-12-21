import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Markdown } from '~/components/ui/markdown'
import { commitsComment, plainText, pullRequestComment, storedSpelling } from './comment'

const REPO = 'https://github.com/acme/web'
const SHA = '5f2e9c1b7a3d4e6f8091a2b3c4d5e6f708192a3b'
const one = (message: string, author = 'Ana Lopez') => commitsComment(REPO, [{ id: SHA, message, author }], 0)

/** The comment as an open story renders it: its tags, and the words a reader sees. */
function shown(text: string) {
	const markup = renderToStaticMarkup(<Markdown>{text}</Markdown>).replace(/^<div[^>]*>|<\/div>$/g, '')
	const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', '#x27': "'" }
	const words = markup.replace(/<[^>]+>/g, '').replace(/&([^;]+);/g, (_, name: string) => entities[name] ?? `&${name};`)
	return { markup, words, tags: markup.match(/<[a-z]+/g) }
}

describe('the comment a commit leaves', () => {
	it('has the short id with its link, the first line and the author', () => {
		expect(one('Round tax to cents\n\nLong story, see the ledger')).toBe(
			`[5f2e9c1](${REPO}/commit/${SHA}) Round tax to cents, Ana Lopez`,
		)
	})

	it.each([
		'**bold** _it_ ~~gone~~ `code`',
		'<script>alert(1)</script><img src=x onerror=alert(1)>',
		'[a](https://evil.example) ![b](https://evil.example/b)',
		'<https://evil.example> &lt;b&gt; &amp;',
		'trailing \\',
	])('shows %s as it was typed', text => {
		const { markup, words, tags } = shown(one(text, text))
		expect(tags).toEqual(['<p', '<a'])
		expect(markup).toContain(`href="${REPO}/commit/${SHA}"`)
		expect(words).toBe(`5f2e9c1 ${text}, ${text}`)
	})

	it('mentions nobody and gives away no address', () => {
		const text = one('Thanks @ana and <!channel>, says bob.smith@example.com', 'carol@example.com')
		expect(text).not.toContain('@')
		expect(text).not.toContain('<')
		expect(text).not.toContain('example.com')
		expect(shown(text).words).toBe('5f2e9c1 Thanks @ana and <!channel>, says bob.smith, carol')
		// Not addresses
		expect(shown(one('Bump @types/node and react@19.1.0')).words).toContain('Bump @types/node and react@19.1.0')
	})

	it('stores text in the spelling search looks for', () => {
		for (const text of ['round_tax', '*bold*', '[WIP]', '<b>', 'R&D', '@types/node', 'a\\b', '~x~ `y`']) {
			expect(one(text, 'x'), text).toContain(`) ${storedSpelling(text)}, x`)
		}
		expect(storedSpelling('plain words 12')).toBe('plain words 12')
	})

	it('stays on one line, of a sensible length, reading left to right', () => {
		expect(plainText('a\u0000b\tc\u202Edrowssap', 100)).toBe('a b c drowssap')
		expect(plainText('x'.repeat(5000), 200)).toHaveLength(200)
		expect(one('One\r\nTwo')).not.toContain('Two')
	})

	it('lists several commits, and counts the ones it leaves out', () => {
		const by = (...authors: string[]) => authors.map((author, i) => ({ id: SHA, message: `Commit ${i + 1}`, author }))
		const line = (text: string) => `- [5f2e9c1](${REPO}/commit/${SHA}) ${text}`
		expect(commitsComment(REPO, by('Ana', 'Bo'), 0)).toBe(`${line('Commit 1, Ana')}\n${line('Commit 2, Bo')}`)
		expect(commitsComment(REPO, by('Ana', 'Ana'), 480)).toBe(`${line('Commit 1, Ana')}\n${line('Commit 2, Ana')}\n- and 480 more`)
	})

	it('says one author once, made as harmless as anywhere else', () => {
		const commits = ['First', 'Second'].map(message => ({ id: SHA, message, author: '*Ana* @bo' }))
		const { words, tags } = shown(commitsComment(REPO, commits, 0))
		expect(words.replace(/\s+/g, ' ').trim()).toBe('2 commits by *Ana* @bo 5f2e9c1 First 5f2e9c1 Second')
		expect(tags).toEqual(['<p', '<ul', '<li', '<a', '<li', '<a'])
	})

	it('names a pull request the same way', () => {
		expect(pullRequestComment(REPO, { number: 7, title: '[Finishes #12] *Tax*', author: 'octocat' })).toBe(
			`[Pull request #7](${REPO}/pull/7) \\[Finishes #12\\] \\*Tax\\*, octocat`,
		)
	})
})
