import { describe, expect, it } from 'vitest';
import { MAX_COLS, MAX_ROWS, detectDelimiter, parseGrid, parseTable, toTable, validateTable } from './table';

describe('detectDelimiter', () => {
	it('prefers a tab', () => {
		expect(detectDelimiter('a\tb,c;d\n1\t2')).toBe('\t');
	});
	it('picks whichever of comma or semicolon the header uses more', () => {
		expect(detectDelimiter('a,b,c')).toBe(',');
		expect(detectDelimiter('a;b;c')).toBe(';');
		expect(detectDelimiter('a;b,c;d')).toBe(';');
	});
	it('defaults to a comma', () => {
		expect(detectDelimiter('')).toBe(',');
		expect(detectDelimiter('just one column')).toBe(',');
	});
	it('only looks at the first line', () => {
		expect(detectDelimiter('a,b\n1;2;3;4')).toBe(',');
	});
});

describe('parseGrid', () => {
	it('reads quoted fields with delimiters, quotes and newlines', () => {
		expect(parseGrid('a,b\n"x, y","say ""hi"""\n"two\nlines",z')).toEqual([
			['a', 'b'],
			['x, y', 'say "hi"'],
			['two\nlines', 'z']
		]);
	});
	it('handles CRLF, a BOM and blank lines', () => {
		expect(parseGrid('﻿a,b\r\n\r\n1,2\r\n')).toEqual([
			['a', 'b'],
			['1', '2']
		]);
	});
	it('trims cells and pads short rows', () => {
		expect(parseGrid('a,b,c\n 1 ,2')).toEqual([
			['a', 'b', 'c'],
			['1', '2', '']
		]);
	});
	it('drops empty columns at the right edge', () => {
		expect(parseGrid('a,b,,\n1,2,,')).toEqual([
			['a', 'b'],
			['1', '2']
		]);
	});
	it('gives an empty grid for empty input', () => {
		expect(parseGrid('')).toEqual([]);
		expect(parseGrid(' \n\n')).toEqual([]);
	});
});

describe('toTable and parseTable', () => {
	it('uses the first record as headers, naming blank ones', () => {
		const t = parseTable('Title,,Year\nDune,x,2021');
		expect(t.headers).toEqual(['Title', 'Column 2', 'Year']);
		expect(t.rows).toEqual([['Dune', 'x', '2021']]);
		expect(t.truncated).toBe(false);
	});
	it('treats every record as data without a header row', () => {
		const t = parseTable('Dune,2021\nArrival,2016', false);
		expect(t.headers).toEqual(['Column 1', 'Column 2']);
		expect(t.rows).toHaveLength(2);
	});
	it('gives an empty table for an empty grid', () => {
		expect(toTable([])).toEqual({ headers: [], rows: [], truncated: false });
	});
	it('keeps only MAX_ROWS rows and says so', () => {
		const grid = [['h'], ...Array.from({ length: MAX_ROWS + 3 }, (_, i) => [String(i)])];
		const t = toTable(grid);
		expect(t.rows).toHaveLength(MAX_ROWS);
		expect(t.truncated).toBe(true);
		expect(toTable(grid.slice(0, MAX_ROWS + 1)).truncated).toBe(false);
	});
});

describe('validateTable', () => {
	const ok = { headers: ['a', 'b'], rows: [['1', '2']] };
	it('accepts a well-formed table and trims it', () => {
		const r = validateTable({ headers: [' a ', ''], rows: [[' 1 ', '2']] });
		expect(r).toEqual({ table: { headers: ['a', 'Column 2'], rows: [['1', '2']], truncated: false } });
	});
	it('rejects the wrong shape', () => {
		for (const raw of [null, 'x', 5, {}, { headers: 'a', rows: [] }]) {
			expect(validateTable(raw)).toHaveProperty('error');
		}
		expect(validateTable({ ...ok, rows: [['1']] })).toHaveProperty('error');
		expect(validateTable({ ...ok, rows: [['1', 2]] })).toHaveProperty('error');
		expect(validateTable({ headers: ['a', 1], rows: [['1', '2']] })).toHaveProperty('error');
	});
	it('rejects an empty table', () => {
		expect(validateTable({ headers: [], rows: [] })).toEqual({ error: 'There are no rows to import.' });
		expect(validateTable({ headers: ['a'], rows: [] })).toEqual({ error: 'There are no rows to import.' });
	});
	it('enforces the column and row limits', () => {
		const cols = Array.from({ length: MAX_COLS + 1 }, (_, i) => `c${i}`);
		expect(validateTable({ headers: cols, rows: [cols] })).toEqual({
			error: `That table has more than ${MAX_COLS} columns.`
		});
		const rows = Array.from({ length: MAX_ROWS + 1 }, () => ['x']);
		expect(validateTable({ headers: ['a'], rows })).toEqual({
			error: `That table has more than ${MAX_ROWS} rows.`
		});
		expect(validateTable({ headers: ['a'], rows: rows.slice(0, MAX_ROWS) })).toHaveProperty('table');
	});
	it('cuts overlong cells and headers', () => {
		const r = validateTable({ headers: ['h'.repeat(600)], rows: [['c'.repeat(25_000)]] });
		if (!('table' in r)) throw new Error('expected a table');
		expect(r.table.headers[0]).toHaveLength(500);
		expect(r.table.rows[0][0]).toHaveLength(20_000);
	});
});
