/** D1 caps a statement's bound values near 100, so a long list goes in several queries. */
export function idChunks<T>(items: readonly T[], size = 90): T[][] {
	return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))
}

/** Reads each chunk at once and joins the rows. */
export async function readChunks<T, Row>(
	items: readonly T[],
	read: (chunk: T[]) => Promise<Row[]>,
	size?: number,
): Promise<Row[]> {
	return (await Promise.all(idChunks(items, size).map(read))).flat()
}
