import { describe, expect, it } from 'vitest';
import {
	buildRows,
	countRows,
	detectHeaderRow,
	guessMapping,
	isSkipped,
	normTitle,
	parseBooleanCell,
	parseDateCell,
	parseNumberCell,
	parseRatingCell,
	planNewFields,
	validateMapping,
	withNewFields,
	type ListContext
} from './sheet';
import type { FieldDef } from '../types';
import { detectDelimiter, MAX_COLS, MAX_ROWS, parseGrid, parseTable, validateTable } from './table';

// The Whiskey template's list shape
const whiskey: ListContext = {
	name: 'Whiskey',
	statuses: [
		{ key: 'wishlist', label: 'Wishlist', group: 'planned' },
		{ key: 'sealed', label: 'Sealed', group: 'active' },
		{ key: 'open', label: 'Open', group: 'active' },
		{ key: 'finished', label: 'Finished', group: 'done' },
		{ key: 'tasted', label: 'Tasted', group: 'done' }
	],
	itemFields: [
		{
			key: 'distillery',
			label: 'Distillery',
			type: 'text',
			scope: 'item',
			options: [],
			unit: null,
			showOnCard: true
		},
		{
			key: 'type',
			label: 'Type',
			type: 'select',
			scope: 'item',
			options: ['Single Malt', 'Bourbon', 'Irish'],
			unit: null,
			showOnCard: false
		},
		{ key: 'age', label: 'Age', type: 'number', scope: 'item', options: [], unit: 'yrs', showOnCard: true },
		{
			key: 'price',
			label: 'Price',
			type: 'number',
			scope: 'item',
			options: [],
			unit: null,
			showOnCard: false
		}
	],
	logFields: [
		{ key: 'nose', label: 'Nose', type: 'longtext', scope: 'log', options: [], unit: null, showOnCard: false }
	],
	existing: {}
};

// Rows from the sheet pasted straight out of a spreadsheet (tab-separated)
const SHEET = [
	['Whiskey Name', 'Cost', 'Distillery', 'Location', 'Daniel Sampled', 'Daniel Rating'],
	['Accord Stone', '$9', '', '', '✓', '2.5/5   Really good'],
	['Black Adder Raw Cask', '$17', '', '', '', ''],
	['Blue Spot Irish Whiskey 7 Year', '', 'Spot', '', '✓', '3/5'],
	['Boann Madeira Cask Finish', '$8', '', '', '✓', '4.5/5   Madeira finish']
]
	.map((r) => r.join('\t'))
	.join('\n');

describe('reading pasted and CSV tables', () => {
	it('reads a spreadsheet paste', () => {
		const t = parseTable(SHEET);
		expect(t.headers).toEqual([
			'Whiskey Name',
			'Cost',
			'Distillery',
			'Location',
			'Daniel Sampled',
			'Daniel Rating'
		]);
		expect(t.rows).toHaveLength(4);
		expect(t.rows[0]).toEqual(['Accord Stone', '$9', '', '', '✓', '2.5/5   Really good']);
	});

	it('handles quoted commas, quotes and newlines in a CSV', () => {
		const t = parseTable('Name,Notes\r\n"Lagavulin 16","Smoky, ""peaty""\nand long"\r\nArdbeg,ok\r\n');
		expect(t.rows).toEqual([
			['Lagavulin 16', 'Smoky, "peaty"\nand long'],
			['Ardbeg', 'ok']
		]);
	});

	it('detects semicolons, drops a BOM, blank lines and empty trailing columns', () => {
		expect(detectDelimiter('a;b;c')).toBe(';');
		expect(detectDelimiter('a,b;c')).toBe(',');
		const t = parseTable('﻿Name;Cost;\n\nOne;5;\nTwo;6;\n');
		expect(t.headers).toEqual(['Name', 'Cost']);
		expect(t.rows).toEqual([
			['One', '5'],
			['Two', '6']
		]);
	});

	it('names blank headers and caps very long sheets', () => {
		expect(parseTable('Name,\nA,x').headers).toEqual(['Name', 'Column 2']);
		const big = `Name\n${Array.from({ length: MAX_ROWS + 5 }, (_, i) => `r${i}`).join('\n')}`;
		const t = parseTable(big);
		expect(t.rows).toHaveLength(MAX_ROWS);
		expect(t.truncated).toBe(true);
		expect(parseTable('').headers).toEqual([]);
	});
});

describe('cell converters', () => {
	it('ratings carry their own scale and trailing text', () => {
		expect(parseRatingCell('2.5/5   Really good')).toEqual({ value: 2.5, max: 5, rest: 'Really good' });
		expect(parseRatingCell('8 out of 10')).toEqual({ value: 8, max: 10, rest: '' });
		expect(parseRatingCell('90%')).toEqual({ value: 90, max: 100, rest: '' });
		expect(parseRatingCell('4,5 - lovely')).toEqual({ value: 4.5, max: null, rest: 'lovely' });
		expect(parseRatingCell('★★★½')).toEqual({ value: 3.5, max: 5, rest: '' });
		expect(parseRatingCell('good')).toBeNull();
		expect(parseRatingCell('3rd')).toBeNull();
		expect(parseRatingCell('')).toBeNull();
	});

	it('numbers ignore currency and units', () => {
		expect(parseNumberCell('$9')).toBe(9);
		expect(parseNumberCell('1,299')).toBe(1299);
		expect(parseNumberCell('12 yrs')).toBe(12);
		expect(parseNumberCell('46%')).toBe(46);
		expect(parseNumberCell('12,5')).toBe(12.5);
		expect(parseNumberCell('abc')).toBeNull();
		expect(parseNumberCell('1,2,3')).toBeNull();
	});

	it('yes/no cells', () => {
		expect(parseBooleanCell('✓')).toBe(true);
		expect(parseBooleanCell('Yes')).toBe(true);
		expect(parseBooleanCell('no')).toBe(false);
		expect(parseBooleanCell('')).toBeNull();
		expect(parseBooleanCell('maybe')).toBeUndefined();
	});

	it('dates in the common spellings', () => {
		expect(parseDateCell('2026-10-10')).toBe('2026-10-10');
		expect(parseDateCell('10/9/2026')).toBe('2026-10-09');
		expect(parseDateCell('25/12/2026')).toBe('2026-12-25'); // day first, since 25 can't be a month
		expect(parseDateCell('Oct 10, 2026')).toBe('2026-10-10');
		expect(parseDateCell('10 October 2026')).toBe('2026-10-10');
		expect(parseDateCell('2/30/2026')).toBeNull();
		expect(parseDateCell('soon')).toBeNull();
	});

	it('two-digit years more than 20 years ahead are in the 1900s', () => {
		expect(parseDateCell('6/15/98', 2026)).toBe('1998-06-15');
		expect(parseDateCell('1/1/35', 2026)).toBe('2035-01-01');
		expect(parseDateCell('1/1/46', 2026)).toBe('2046-01-01'); // exactly 20 ahead
		expect(parseDateCell('1/1/47', 2026)).toBe('1947-01-01');
		expect(parseDateCell('1/1/2098', 2026)).toBe('2098-01-01'); // four digits are taken as written
	});

	it('titles compare without punctuation, case or accents', () => {
		expect(normTitle('Bushmills 10-Year')).toBe(normTitle('bushmills 10 year'));
		expect(normTitle('Beyoncé')).toBe('beyonce');
	});
});

describe('guessing where columns go', () => {
	const table = parseTable(SHEET);
	const mapping = guessMapping(table, whiskey);

	it('maps your whiskey sheet', () => {
		expect(mapping.targets).toEqual([
			'basic:name',
			'field:price', // "Cost" is this list's Price
			'field:distillery',
			'skip', // Location is empty in every row
			'basic:status', // "Daniel Sampled"
			'basic:rating' // "Daniel Rating"
		]);
		expect(validateMapping(mapping, table, whiskey)).toBeNull();
	});

	it('✓ means Tasted, a blank means Wishlist, and the text after a rating becomes notes', () => {
		expect(mapping.statusMap).toEqual({ '': 'wishlist', '✓': 'tasted' });
		expect(mapping.ratingNotes).toBe(true);
	});

	it('turns a column the list lacks into a new field of the right type', () => {
		const t = parseTable(
			'Name\tLocation\tOpened\tVintage\tHave it\nA\tShelf 2\t1/5/2026\t2019\tyes\nB\tBar\t3/6/2026\t2020\tno'
		);
		const m = guessMapping(t, whiskey);
		expect(m.targets).toEqual(['basic:name', 'new:text', 'new:date', 'new:number', 'new:boolean']);
		const fields = planNewFields(t, m, whiskey);
		expect(fields.map((f) => f.key)).toEqual(['location', 'opened', 'vintage', 'have_it']);
	});

	it('only offers details about when it happened if there is a Date column', () => {
		const t = parseTable('Name\tDate\tWhere\tNose\nA\t10/10/2026\tBar\tsmoke');
		const m = guessMapping(t, whiskey);
		expect(m.targets).toEqual(['basic:name', 'log:date', 'log:where', 'logfield:nose']);
		expect(
			validateMapping({ ...m, targets: ['basic:name', 'skip', 'log:where', 'skip'] }, t, whiskey)
		).toMatch(/Date column/);
	});

	it('still finds the names when the list already has a field called like the name column', () => {
		const ctx = {
			...whiskey,
			itemFields: [
				...whiskey.itemFields,
				{ ...whiskey.itemFields[0], key: 'whiskey_name', label: 'Whiskey Name' }
			]
		};
		const t = parseTable('Whiskey Name\tCost\tDate Sampled\nAccord Stone\t9\t2025-12-02');
		const m = guessMapping(t, ctx);
		expect(m.targets).toEqual(['basic:name', 'field:price', 'log:date']);
		expect(validateMapping(m, t, ctx)).toBeNull();
	});

	it('refuses a mapping that sends two columns to the same place or has no name', () => {
		expect(
			validateMapping({ ...mapping, targets: mapping.targets.map(() => 'basic:name') }, table, whiskey)
		).toMatch(/same place/);
		expect(
			validateMapping({ ...mapping, targets: mapping.targets.map(() => 'skip') }, table, whiskey)
		).toMatch(/names/);
		expect(
			validateMapping(
				{ ...mapping, targets: ['basic:name', 'field:nope', 'skip', 'skip', 'skip', 'skip'] },
				table,
				whiskey
			)
		).toMatch(/no longer exists/);
	});
});

describe('building rows', () => {
	const table = parseTable(SHEET);
	const mapping = guessMapping(table, whiskey);
	const rows = buildRows(table, mapping, whiskey);

	it('rating, status, price and notes', () => {
		const accord = rows[0];
		expect(accord.name).toBe('Accord Stone');
		expect(accord.custom).toEqual({ price: 9 });
		expect(accord.status).toBe('tasted');
		expect(accord.rating).toBe(50); // 2.5 of 5, on this list's 100-point scale
		// The rating and the text after it live on a log; with no Date column it is dated the day of the import
		expect(accord.log).toEqual({
			date: null,
			notes: 'Really good',
			rating: 50,
			where: undefined,
			custom: {}
		});
		expect(accord.description).toBeUndefined();
		expect(rows[2].rating).toBe(60);
		expect(rows[3].rating).toBe(90);
		expect(rows[3].log?.notes).toBe('Madeira finish');
		expect(rows[2].custom).toEqual({ distillery: 'Spot' });
	});

	it('a blank sampled cell is Wishlist, and is flagged so existing items keep their status', () => {
		expect(rows[1].status).toBe('wishlist');
		expect(rows[1].statusFromBlank).toBe(true);
		expect(rows[1].rating).toBeUndefined();
		expect(rows[1].log).toBeUndefined(); // no date, no rating and no notes: nothing to log
	});

	it('converts ratings to whole numbers out of 10, and uses the picked scale for bare numbers', () => {
		const stars = whiskey;
		const rate = (sheet: string, pick?: number) => {
			const t = parseTable(sheet);
			const m = guessMapping(t, stars);
			return buildRows(t, pick ? { ...m, ratingMax: pick } : m, stars).map((r) => r.rating);
		};
		// Bare numbers up to 5 are stars; a cell that states its own scale keeps it
		expect(rate('Name\tRating\nA\t4.5\nB\t3\nC\t8/10')).toEqual([90, 60, 80]);
		// Up to 10 means out of 10
		expect(rate('Name\tRating\nA\t9\nB\t6')).toEqual([90, 60]);
		// Bigger numbers mean out of 100, and anything between rounds to a whole number out of 10
		expect(rate('Name\tRating\nA\t85\nB\t60')).toEqual([90, 60]);
		expect(rate('Name\tRating\nA\t7.5/10\nB\t3.5/5')).toEqual([80, 70]);
		// The scale can be picked by hand: "4" is 4 out of 10, not 4 stars
		expect(rate('Name\tRating\nA\t4\nB\t3', 10)).toEqual([40, 30]);
		// Above the scale is left out, not clamped
		const t = parseTable('Name\tRating\nA\t11/10');
		const [row] = buildRows(t, guessMapping(t, stars), stars);
		expect(row.rating).toBeUndefined();
		expect(row.issues[0].message).toMatch(/above 10/);
	});

	it('flags cells it could not use instead of failing the row', () => {
		const t = parseTable('Name\tCost\tAge\nA\tfree\t12 yrs');
		const [row] = buildRows(t, guessMapping(t, whiskey), whiskey);
		expect(row.custom).toEqual({ age: 12 });
		expect(row.issues).toHaveLength(1);
		expect(row.issues[0].col).toBe(1);
	});

	it('creates a log when there is a date', () => {
		const t = parseTable(
			'Name\tDate\tWhere\tNose\tRating\nA\t10/10/2026\tBar\tsmoke\t4/5\nB\t\t\t\t3/5\nC\tsoon\t\t\t'
		);
		const r = buildRows(t, guessMapping(t, whiskey), whiskey);
		expect(r[0].log).toEqual({
			date: '2026-10-10',
			where: 'Bar',
			notes: undefined,
			rating: 80,
			custom: { nose: 'smoke' }
		});
		// No date: the rating still gets a log, dated the day of the import
		expect(r[1].log).toEqual({ date: null, where: undefined, notes: undefined, rating: 60, custom: {} });
		expect(r[2].log).toBeUndefined();
		expect(r[2].issues[0].message).toMatch(/isn't a date/);
	});

	it('pick-one fields reuse existing choices case-insensitively and report new ones', () => {
		const t = parseTable('Name\tType\nA\tbourbon\nB\tRye');
		const r = buildRows(t, guessMapping(t, whiskey), whiskey);
		expect(r[0].custom).toEqual({ type: 'Bourbon' });
		expect(r[0].newChoices).toEqual({});
		expect(r[1].custom).toEqual({ type: 'Rye' });
		expect(r[1].newChoices).toEqual({ type: ['Rye'] });
	});

	it('marks rows that update existing items, repeats and blanks', () => {
		const ctx = { ...whiskey, existing: { [normTitle('Accord Stone')]: 7 } };
		const t = parseTable('Name\nAccord Stone\nNew One\nnew-one\n\n  \nOther');
		const r = buildRows(t, guessMapping(t, ctx), ctx);
		expect(r.map((x) => x.result)).toEqual(['update', 'new', 'duplicate', 'new']);
		expect(r[0].existingId).toBe(7);
		const skipped = r.filter((x) => isSkipped(x)).map((x) => x.index);
		expect(skipped).toEqual([2]);
		// The user's tick wins for a repeat, never for a blank row
		expect(isSkipped(r[2], true)).toBe(false);
		expect(isSkipped(r[0], false)).toBe(true);
		expect(isSkipped({ result: 'blank' }, true)).toBe(true);
		expect(countRows(r, new Set(skipped))).toEqual({
			rows: 4,
			created: 2,
			updated: 1,
			skipped: 1,
			logs: 0
		});
	});

	it('new fields become ordinary fields before rows are built', () => {
		const t = parseTable('Name\tLocation\nA\tShelf 2');
		const m = guessMapping(t, whiskey);
		const resolved = withNewFields(m, whiskey, planNewFields(t, m, whiskey));
		expect(resolved.mapping.targets).toEqual(['basic:name', 'field:location']);
		const [row] = buildRows(t, resolved.mapping, resolved.ctx);
		expect(row.custom).toEqual({ location: 'Shelf 2' });
	});
});

describe('choices and yes/no cells', () => {
	const field = (key: string, type: FieldDef['type'], scope: FieldDef['scope'] = 'item'): FieldDef => ({
		key,
		label: key,
		type,
		scope,
		options: [],
		unit: null,
		showOnCard: false
	});
	const ctx: ListContext = {
		...whiskey,
		itemFields: [...whiskey.itemFields, field('cask', 'multiselect'), field('opened', 'boolean')],
		logFields: [field('glass', 'select', 'log')]
	};
	const build = (text: string, targets: string[]) =>
		buildRows(parseTable(text), { targets, statusMap: {}, ratingMax: null, ratingNotes: false }, ctx);

	it('a new choice in different capitals is one choice, in the first spelling', () => {
		const rows = build('Name\tType\tCask\nA\tScotch\tSherry, sherry\nB\tscotch\tSHERRY, Port', [
			'basic:name',
			'field:type',
			'field:cask'
		]);
		expect(rows.map((r) => r.custom)).toEqual([
			{ type: 'Scotch', cask: ['Sherry'] },
			{ type: 'Scotch', cask: ['Sherry', 'Port'] }
		]);
		expect(rows[1].shown).toEqual(['B', 'Scotch', 'Sherry, Port']);
		expect(rows[1].newChoices).toEqual({ type: ['Scotch'], cask: ['Sherry', 'Port'] });
	});

	it('new choices for log fields are reported too', () => {
		const rows = build('Name\tDate\tGlass\nA\t2026-01-01\tCopita\nB\t2026-01-02\tcopita\nC\t\tNosing', [
			'basic:name',
			'log:date',
			'logfield:glass'
		]);
		expect(rows[1].log?.custom).toEqual({ glass: 'Copita' });
		expect(rows.map((r) => r.newLogChoices)).toEqual([{ glass: ['Copita'] }, { glass: ['Copita'] }, {}]);
	});

	it('a No is listed as cleared, and an empty cell is not', () => {
		const rows = build('Name\tOpened\nA\tno\nB\t\nC\tyes', ['basic:name', 'field:opened']);
		expect(rows.map((r) => r.cleared)).toEqual([['opened'], [], []]);
		expect(rows.map((r) => r.custom)).toEqual([{}, {}, { opened: true }]);
	});
});

describe('is the first row column names?', () => {
	const grid = (text: string) => parseGrid(text);

	it('yes for a sheet with headers, including your whiskey sheet', () => {
		expect(detectHeaderRow(grid(SHEET), whiskey)).toBe(true);
		expect(detectHeaderRow(grid('Name\tRating\nA\t4/5\nB\t3/5'), whiskey)).toBe(true);
		expect(detectHeaderRow(grid('Name\tYear\nA\t2020\nB\t2021'), whiskey)).toBe(true);
		expect(detectHeaderRow(grid('Name'), whiskey)).toBe(true);
	});

	it('no when the first row is a whiskey with a price, a yes/no and a rating', () => {
		const noHeaders = [
			['Accord Stone', '$9', 'Spot', '', 'true', '2.5/5'],
			['Black Adder Raw Cask', '$17', '', '', '', ''],
			['Boann Madeira Cask Finish', '$8', '', '', 'true', '4.5/5']
		]
			.map((r) => r.join('\t'))
			.join('\n');
		expect(detectHeaderRow(grid(noHeaders), whiskey)).toBe(false);
		expect(detectHeaderRow(grid('Lagavulin\t2025-10-10\nArdbeg\t2025-11-01'), whiskey)).toBe(false);
	});

	it('no when the first row names items already in the list', () => {
		const ctx = { ...whiskey, existing: { [normTitle('Accord Stone')]: 1 } };
		expect(detectHeaderRow(grid('Accord Stone\tTop\nOther\tLow'), ctx)).toBe(false);
		expect(detectHeaderRow(grid('Accord Stone\tTop\nOther\tLow'), whiskey)).toBe(true);
	});

	it('is cautious: text that merely sits above numbers is still a header', () => {
		expect(detectHeaderRow(grid('Whiskey\tPrice\nA\t9\nB\t12'), whiskey)).toBe(true);
		expect(detectHeaderRow(grid('A\tB\nC\tD'), whiskey)).toBe(true);
	});
});

describe('no header row', () => {
	const noHeaders = [
		['Accord Stone', '$9', 'Spot', '', 'true', '2.5/5   Really good'],
		['Black Adder Raw Cask', '$17', '', '', 'false', ''],
		['Boann Madeira Cask Finish', '$8', 'Boann', '', 'true', '4.5/5']
	]
		.map((r) => r.join('\t'))
		.join('\n');

	it('keeps the first row as data and calls the columns Column 1, 2…', () => {
		const t = parseTable(noHeaders, false);
		expect(t.headers).toEqual(['Column 1', 'Column 2', 'Column 3', 'Column 4', 'Column 5', 'Column 6']);
		expect(t.rows).toHaveLength(3);
		expect(t.rows[0][0]).toBe('Accord Stone');
		expect(parseTable(noHeaders).rows).toHaveLength(2);
	});

	it('maps columns by their contents when the headers are generic', () => {
		const t = parseTable(noHeaders, false);
		const m = guessMapping(t, whiskey);
		expect(m.targets).toEqual([
			'basic:name',
			'field:price',
			'new:text', // distillery-ish text: the user picks
			'skip', // empty
			'basic:status',
			'basic:rating'
		]);
		expect(validateMapping(m, t, whiskey)).toBeNull();
		const rows = buildRows(t, m, whiskey);
		expect(rows[0]).toMatchObject({ name: 'Accord Stone', status: 'tasted', rating: 50 });
		expect(rows[0].custom).toEqual({ price: 9 });
	});

	it('finds dates by content, and prefers the column holding names already in the list', () => {
		const ctx = { ...whiskey, existing: { [normTitle('Accord Stone')]: 4 } };
		const t = parseTable('Spot\tAccord Stone\t2025-12-02\nBoann\tOther\t2026-01-03', false);
		expect(guessMapping(t, ctx).targets).toEqual(['new:text', 'basic:name', 'log:date']);
	});

	it('does not touch real headers', () => {
		expect(guessMapping(parseTable('Foo\tBar\nA\t$9'), whiskey).targets).toEqual([
			'basic:name',
			'new:number'
		]);
	});
});

describe('edited cells', () => {
	it('rows, previews and duplicate detection follow the edited values', () => {
		const ctx = { ...whiskey, existing: { [normTitle('Accord Stone')]: 7 } };
		const t = parseTable('Name\tCost\tRating\nAccord Stoen\t$9\t2.5/5\nOther\tfree\t4/5\nOther\t3\t3/5');
		const m = guessMapping(t, ctx);
		const before = buildRows(t, m, ctx);
		expect(before.map((r) => r.result)).toEqual(['new', 'new', 'duplicate']);
		expect(before[1].issues.map((i) => i.col)).toEqual([1]);

		// Fix the typo, the price, and the repeated name
		const edited = {
			...t,
			rows: t.rows.map((r, i) =>
				i === 0 ? ['Accord Stone', r[1], r[2]] : i === 1 ? [r[0], '12', '8/5'] : ['Third', r[1], r[2]]
			)
		};
		const after = buildRows(edited, m, ctx);
		expect(after.map((r) => r.result)).toEqual(['update', 'new', 'new']);
		expect(after[0].existingId).toBe(7);
		expect(after[1].custom).toEqual({ price: 12 });
		expect(after[1].issues.map((i) => i.col)).toEqual([2]); // 8 is above 5
		expect(after[1].shown[1]).toBe('12');
		expect(after[2].name).toBe('Third');
	});
});

describe('checking a table the browser sends', () => {
	const ok = { headers: ['Name', ' '], rows: [[' A ', 'x']] };

	it('accepts a well-formed table and tidies it', () => {
		const v = validateTable(ok);
		expect('table' in v && v.table).toEqual({
			headers: ['Name', 'Column 2'],
			rows: [['A', 'x']],
			truncated: false
		});
	});

	it('rejects the wrong shape, ragged rows and non-text cells', () => {
		for (const bad of [
			null,
			'x',
			{},
			{ headers: 'Name', rows: [] },
			{ headers: ['Name'], rows: [['A', 'extra']] },
			{ headers: ['Name'], rows: [[5]] },
			{ headers: [1], rows: [['A']] },
			{ headers: ['Name'], rows: ['A'] }
		]) {
			expect(validateTable(bad)).toHaveProperty('error');
		}
		expect(validateTable({ headers: ['Name'], rows: [] })).toHaveProperty('error');
	});

	it('rejects too many rows or columns', () => {
		const rows = Array.from({ length: MAX_ROWS + 1 }, () => ['A']);
		expect(validateTable({ headers: ['Name'], rows })).toHaveProperty('error');
		const wide = Array.from({ length: MAX_COLS + 1 }, (_, i) => `c${i}`);
		expect(validateTable({ headers: wide, rows: [wide] })).toHaveProperty('error');
	});
});
