export type StoryParam = { number: number } | { id: string }

// ?story=12 and ?story=TR-12 are story numbers; anything else is a story id from older links
export function parseStoryParam(value: string | null): StoryParam | null {
	const trimmed = value?.trim()
	if (!trimmed) return null
	const numberMatch = /^(?:TR-)?(\d+)$/i.exec(trimmed)
	if (numberMatch) return { number: Number(numberMatch[1]) }
	return { id: trimmed }
}

/** A story as someone types it: 12, #12 or TR-12 is its number, anything else an id. */
export function parseStoryRef(value: string): StoryParam {
	return parseStoryParam(value.trim().replace(/^#/, '')) ?? { id: value }
}

export const namesStory =
	(param: StoryParam) =>
	(story: { id: string; number: number }): boolean =>
		'number' in param ? story.number === param.number : story.id === param.id

/** Names only the story: it may have left the view it was copied from by the time someone opens the link. */
export function storyLink(href: string, storyNumber: number): string {
	const url = new URL(href)
	url.search = ''
	url.searchParams.set('story', String(storyNumber))
	return url.toString()
}
