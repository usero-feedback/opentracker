export class CsvError extends Error {}

// Cells starting with = + - @ tab or CR run as formulas in Excel or Sheets, so the export prefixes them with '.
// One already starting with ' and one of those gets a second ', so the import's strip of one ' gives it back.
export const escapeFormula = (value: string) => (/^'?[=+\-@\t\r]/.test(value) ? `'${value}` : value)

export const unescapeFormula = (value: string) => (/^''?[=+\-@\t\r]/.test(value) ? value.slice(1) : value)

/** RFC 4180 CSV: quoted cells may hold commas, quotes ("") and line breaks; CRLF, LF or CR line endings; leading BOM ignored. */
export function parseCsv(text: string): string[][] {
	const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
	const rows: string[][] = []
	let row: string[] = []
	let cell = ''
	let inQuotes = false
	let quoteStartLine = 0
	let line = 1
	let i = 0

	const endRow = () => {
		row.push(cell)
		cell = ''
		// Blank lines (a lone empty cell) carry no data
		if (row.length > 1 || row[0] !== '') rows.push(row)
		row = []
	}

	while (i < input.length) {
		const ch = input[i]
		if (inQuotes) {
			if (ch === '"') {
				if (input[i + 1] === '"') {
					cell += '"'
					i += 2
					continue
				}
				inQuotes = false
				i++
				continue
			}
			if (ch === '\r' && input[i + 1] === '\n') {
				cell += '\n'
				i += 2
				line++
				continue
			}
			if (ch === '\n' || ch === '\r') {
				cell += '\n'
				line++
				i++
				continue
			}
			cell += ch
			i++
			continue
		}
		if (ch === '"' && cell === '') {
			inQuotes = true
			quoteStartLine = line
			i++
		} else if (ch === ',') {
			row.push(cell)
			cell = ''
			i++
		} else if (ch === '\r' || ch === '\n') {
			endRow()
			line++
			i += ch === '\r' && input[i + 1] === '\n' ? 2 : 1
		} else {
			cell += ch
			i++
		}
	}
	if (inQuotes) throw new CsvError(`A quoted cell that starts on line ${quoteStartLine} never closes. The file may be cut short.`)
	if (cell !== '' || row.length > 0) endRow()
	return rows
}
