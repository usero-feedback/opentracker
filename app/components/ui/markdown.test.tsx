import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { taskProgress } from '~/utils/tasks'
import { Markdown } from './markdown'

describe('Markdown task lists', () => {
	it('gives a checkbox only to the bullet tasks the card counts and can tick', () => {
		const description = ['- [ ] Dash', '* [x] Star', '+ [ ] Plus', '', '1. [ ] Numbered', '', '> - [ ] Quoted'].join('\n')
		const html = renderToStaticMarkup(
			<Markdown gfm onToggleTask={() => {}}>
				{description}
			</Markdown>,
		)
		expect(html.match(/type="checkbox"/g)).toHaveLength(3)
		expect(taskProgress(description)).toEqual({ done: 1, total: 3 })
		expect(html).toContain('<span>[ ]</span> Numbered')
		expect(html).toContain('<span>[ ]</span> Quoted')
	})
})
