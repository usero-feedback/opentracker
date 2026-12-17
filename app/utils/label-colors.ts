/** Readable on the dark board as text and as a tinted chip. */
export const LABEL_COLORS = ['#60a5fa', '#34d399', '#fbbf24', '#f87171', '#a78bfa', '#f472b6', '#2dd4bf', '#fb923c'] as const

export function defaultLabelColor(name: string): string {
	let hash = 0
	for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
	return LABEL_COLORS[hash % LABEL_COLORS.length]
}

// No commas: the CSV export joins labels with ", " and the import splits on them, as Pivotal does
export function normaliseLabelName(name: string): string {
	return name.replace(/,/g, ' ').trim().replace(/\s+/g, ' ')
}

export function findLabelByName<T extends { name: string }>(labels: T[], name: string): T | undefined {
	const wanted = normaliseLabelName(name).toLowerCase()
	return labels.find(l => l.name.toLowerCase() === wanted)
}
