import { describe, expect, it } from 'vitest'
import { rewriteStoryLinks } from './links'

const URL_OF = 'https://t.example/tracker/p1?story=12'
const rewrite = (text: string) => rewriteStoryLinks(text, id => (id === '187000109' ? URL_OF : undefined)).text

describe('rewriteStoryLinks', () => {
	it.each([
		'https://www.pivotaltracker.com/story/show/187000109',
		'http://www.pivotaltracker.com/story/show/187000109',
		'https://pivotaltracker.com/story/show/187000109',
		'https://www.pivotaltracker.com/n/projects/2345678/stories/187000109',
		'http://pivotaltracker.com/n/projects/2345678/stories/187000109/',
		'HTTPS://WWW.PivotalTracker.com/story/show/187000109',
	])('points %s at the imported story', link => {
		expect(rewrite(link)).toBe(URL_OF)
		expect(rewrite(`Same as ${link}.\nIs it ${link}? (${link}), [this](${link}) <${link}>`)).toBe(
			`Same as ${URL_OF}.\nIs it ${URL_OF}? (${URL_OF}), [this](${URL_OF}) <${URL_OF}>`,
		)
	})

	it.each([
		['a story outside the import', 'https://www.pivotaltracker.com/story/show/187000110'],
		['a longer id', 'https://www.pivotaltracker.com/story/show/1870001099'],
		['a link to a comment', 'https://www.pivotaltracker.com/story/show/187000109/comments/221'],
		['a link with a query', 'https://www.pivotaltracker.com/story/show/187000109?tab=x'],
		['an epic', 'https://www.pivotaltracker.com/epic/show/187000109'],
		['a project', 'https://www.pivotaltracker.com/n/projects/187000109'],
		['another site', 'https://pivotaltracker.com.evil.example/story/show/187000109'],
		['another subdomain', 'https://docs.pivotaltracker.com/story/show/187000109'],
		['an archived copy', 'https://web.archive.org/web/2024/https://www.pivotaltracker.com/story/show/187000109'],
		['a link in a parameter', 'https://r.example/?to=https://www.pivotaltracker.com/story/show/187000109'],
		['a bare id', '#187000109'],
		["the import's own note", '[Pivotal #187000109](https://www.pivotaltracker.com/story/show/187000109)'],
	])('leaves %s', (_, text) => {
		expect(rewrite(`See ${text} first`)).toBe(`See ${text} first`)
	})

	it('leaves code, whichever way it is written', () => {
		const link = 'https://www.pivotaltracker.com/story/show/187000109'
		const code = [
			`Run \`open ${link}\` now`,
			`\`\`a \` ${link}\`\``,
			`\`\`\`sh\ncurl ${link}\n\`\`\``,
			`~~~\n${link}\n~~~`,
			`Text\n\n    ${link}\n`,
			`- item\n\n  \`\`\`\n  ${link}\n  \`\`\``,
			`\`\`\`\nnever closed ${link}`,
		]
		for (const text of code) expect(rewrite(text)).toBe(text)
		expect(rewrite(`${link} \`${link}\` ${link}`)).toBe(`${URL_OF} \`${link}\` ${URL_OF}`)
		// Backticks that open nothing
		expect(rewrite(`a \` b ${link}`)).toBe(`a \` b ${URL_OF}`)
	})

	it('changes nothing else, character for character', () => {
		const link = 'http://pivotaltracker.com/story/show/187000109'
		const odd = `\t* Zeile\u00a0eins  \r\n\r\n<b>${link}</b> &amp; \\_x\\_ 🎉 ${link}\n\n\n| a | b |\n|--|--|\n| ${link} | \`x\` |  `
		expect(rewrite(odd)).toBe(odd.replaceAll(link, URL_OF))
		expect(rewriteStoryLinks(odd, () => URL_OF).links).toBe(3)
	})
})
