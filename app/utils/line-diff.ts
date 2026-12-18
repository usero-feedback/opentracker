export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string } | { kind: 'gap'; count: number }

// Past this many line pairs the LCS table gets slow; fall back to old then new
const MAX_CELLS = 400_000

/** A line diff of two texts, with unchanged runs beyond `context` lines of a change folded into gaps. */
export function lineDiff(before: string, after: string, context = 1): DiffLine[] {
	const a = before.split('\n')
	const b = after.split('\n')
	const full: Array<{ kind: 'same' | 'removed' | 'added'; text: string }> = []
	if (a.length * b.length > MAX_CELLS) {
		for (const text of a) full.push({ kind: 'removed', text })
		for (const text of b) full.push({ kind: 'added', text })
	} else {
		// lcs[i][j]: longest common subsequence of a[i..] and b[j..]
		const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
		for (let i = a.length - 1; i >= 0; i--) {
			for (let j = b.length - 1; j >= 0; j--) {
				lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
			}
		}
		let i = 0
		let j = 0
		while (i < a.length || j < b.length) {
			if (i < a.length && j < b.length && a[i] === b[j]) {
				full.push({ kind: 'same', text: a[i] })
				i++
				j++
			} else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
				full.push({ kind: 'removed', text: a[i] })
				i++
			} else {
				full.push({ kind: 'added', text: b[j] })
				j++
			}
		}
	}

	const near = full.map((line, index) =>
		full.slice(Math.max(0, index - context), index + context + 1).some(other => other.kind !== 'same' || line.kind !== 'same'),
	)
	const out: DiffLine[] = []
	full.forEach((line, index) => {
		if (near[index]) {
			out.push(line)
			return
		}
		const last = out.at(-1)
		if (last?.kind === 'gap') last.count++
		else out.push({ kind: 'gap', count: 1 })
	})
	return out
}
