import { describe, expect, it } from 'vitest'
import { CsvError, parseCsv } from './csv'

describe('parseCsv', () => {
	it('splits plain rows and cells', () => {
		expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
			['a', 'b', 'c'],
			['1', '2', '3'],
		])
	})

	it('keeps commas, escaped quotes and line breaks inside quoted cells', () => {
		expect(parseCsv('title,body\n"Hello, world","She said ""hi""\nthen left"\n')).toEqual([
			['title', 'body'],
			['Hello, world', 'She said "hi"\nthen left'],
		])
	})

	it('treats CRLF, LF and CR the same, inside and outside quotes', () => {
		const expected = [
			['a', 'b'],
			['x\ny', 'z'],
		]
		expect(parseCsv('a,b\r\n"x\r\ny",z\r\n')).toEqual(expected)
		expect(parseCsv('a,b\r"x\ry",z\r')).toEqual(expected)
		expect(parseCsv('a,b\n"x\ny",z')).toEqual(expected)
	})

	it('drops a leading byte order mark', () => {
		expect(parseCsv('\uFEFFId,Title\n1,Hi')[0]).toEqual(['Id', 'Title'])
	})

	it('keeps empty cells, including trailing ones', () => {
		expect(parseCsv('a,,c,\n,,,\n')).toEqual([
			['a', '', 'c', ''],
			['', '', '', ''],
		])
	})

	it('skips blank lines', () => {
		expect(parseCsv('a\n\n\nb\n\n')).toEqual([['a'], ['b']])
	})

	it('reads a quoted empty cell as empty', () => {
		expect(parseCsv('"",x')).toEqual([['', 'x']])
	})

	it('says where an unclosed quote starts', () => {
		expect(() => parseCsv('a,b\n1,"never closed\nmore')).toThrow(CsvError)
		expect(() => parseCsv('a,b\n1,"never closed\nmore')).toThrow(/line 2/)
	})
})
