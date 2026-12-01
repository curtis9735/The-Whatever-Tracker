// Reads a table pasted from a spreadsheet (tab-separated) or a CSV file (comma or semicolon).
// Client-safe: the import page previews with it, and the server re-reads with it on import.

export const MAX_ROWS = 5000;

export interface Table {
	headers: string[];
	rows: string[][];
	/** More data rows than MAX_ROWS were given; only the first MAX_ROWS are kept */
	truncated: boolean;
}

/** Tab when pasted from a spreadsheet; otherwise whichever of comma or semicolon the header row uses more. */
export function detectDelimiter(text: string) {
	const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
	if (firstLine.includes('\t')) return '\t';
	const count = (ch: string) => firstLine.split(ch).length - 1;
	return count(';') > count(',') ? ';' : ',';
}

/** RFC 4180 records: quoted fields may hold the delimiter, newlines and "" for a quote. */
function records(text: string, delimiter: string) {
	const out: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quoted) {
			if (ch !== '"') field += ch;
			else if (text[i + 1] === '"') {
				field += '"';
				i++;
			} else quoted = false;
		} else if (ch === '"' && field === '') {
			quoted = true;
		} else if (ch === delimiter) {
			row.push(field);
			field = '';
		} else if (ch === '\n' || ch === '\r') {
			if (ch === '\r' && text[i + 1] === '\n') i++;
			row.push(field);
			out.push(row);
			row = [];
			field = '';
		} else {
			field += ch;
		}
	}
	if (field !== '' || row.length) {
		row.push(field);
		out.push(row);
	}
	return out;
}

/** Every non-empty record, trimmed and padded to the same width (empty columns at the right edge dropped). */
export function parseGrid(text: string): string[][] {
	const clean = text.replace(/^﻿/, '');
	const all = records(clean, detectDelimiter(clean)).filter((r) => r.some((c) => c.trim() !== ''));
	if (!all.length) return [];
	// Drop columns that are empty all the way down at the right edge (spreadsheets pad rows)
	let width = Math.max(...all.map((r) => r.length));
	while (width > 0 && all.every((r) => !(r[width - 1] ?? '').trim())) width--;
	return all.map((r) => Array.from({ length: width }, (_, j) => (r[j] ?? '').trim()));
}

/** A grid as a table. Without a header row, every record is data and the columns are "Column 1", "Column 2"… */
export function toTable(grid: string[][], headerRow = true): Table {
	if (!grid.length || !grid[0].length) return { headers: [], rows: [], truncated: false };
	const body = headerRow ? grid.slice(1) : grid;
	return {
		headers: grid[0].map((h, j) => (headerRow && h) || `Column ${j + 1}`),
		rows: body.slice(0, MAX_ROWS),
		truncated: body.length > MAX_ROWS
	};
}

export function parseTable(text: string, headerRow = true): Table {
	return toTable(parseGrid(text), headerRow);
}

// --- A table sent back by the browser (possibly edited) ----------------------------------

export const MAX_COLS = 200;
export const MAX_CELL = 20_000;
const MAX_HEADER = 500;

/** Checks a table the browser sent (shape and size), so the server never trusts it blindly. */
export function validateTable(raw: unknown): { table: Table } | { error: string } {
	const bad = { error: 'The table could not be read. Reload the page and try again.' };
	if (!raw || typeof raw !== 'object') return bad;
	const { headers, rows } = raw as { headers?: unknown; rows?: unknown };
	if (!Array.isArray(headers) || !Array.isArray(rows)) return bad;
	if (!headers.length || !rows.length) return { error: 'There are no rows to import.' };
	if (headers.length > MAX_COLS) return { error: `That table has more than ${MAX_COLS} columns.` };
	if (rows.length > MAX_ROWS) return { error: `That table has more than ${MAX_ROWS} rows.` };
	if (!headers.every((h) => typeof h === 'string')) return bad;
	const width = headers.length;
	const out: string[][] = [];
	for (const r of rows) {
		if (!Array.isArray(r) || r.length !== width || !r.every((c) => typeof c === 'string')) return bad;
		out.push(r.map((c: string) => c.trim().slice(0, MAX_CELL)));
	}
	return {
		table: {
			headers: headers.map((h: string, j) => h.trim().slice(0, MAX_HEADER) || `Column ${j + 1}`),
			rows: out,
			truncated: false
		}
	};
}
