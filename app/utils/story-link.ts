export type StoryParam = { number: number } | { id: string }

// ?story=12 and ?story=TR-12 are story numbers; anything else is a story id from older links
export function parseStoryParam(value: string | null): StoryParam | null {
	const trimmed = value?.trim()
	if (!trimmed) return null
	const numberMatch = /^(?:TR-)?(\d+)$/i.exec(trimmed)
	if (numberMatch) return { number: Number(numberMatch[1]) }
	return { id: trimmed }
}

export function storyLink(href: string, storyNumber: number): string {
	const url = new URL(href)
	url.searchParams.set('story', String(storyNumber))
	return url.toString()
}
