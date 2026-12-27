import { z } from 'zod'

export const pivotalIdArg = z.string().regex(/^\d{1,20}$/)

/** The id in a search for one story, "187000109", "#187000109" or "TR-12"; null when the search is for text. */
export function idInSearch(search: string): string | null {
	return /^(?:#|TR-)?(\d{1,20})$/i.exec(search.trim())?.[1] ?? null
}

// What every import writes under a line of its own: "Pivotal #1", linked to Pivotal when the export had the story's URL
const IMPORT_NOTE =
	/(?:^|\n\n)---\n\n(?:\[Pivotal #(\d{1,20})\]\(https?:\/\/(?:www\.)?pivotaltracker\.com\/[^\s)]*?\/(\d{1,20})\/?\)|Pivotal #(\d{1,20}))[.,]/gi

/** The Pivotal id an import left in a description; null when there is none, or more than one to choose from. */
export function importedPivotalId(description: string): string | null {
	const ids = new Set<string>()
	for (const [, named, linked, plain] of description.matchAll(IMPORT_NOTE)) {
		if (named !== linked) return null
		ids.add(named ?? plain)
	}
	const [id, ...others] = ids
	return id === undefined || others.length > 0 ? null : id
}
