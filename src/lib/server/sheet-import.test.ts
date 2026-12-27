import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-sheet-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const { addFieldDefinition, createCategoryFromTemplate, getCategoryById } =
	await import('./services/categories');
const { getItemDetail, localDay } = await import('./services/items');
const { applySheetTable, listContext } = await import('./import/sheet');
const { guessMapping } = await import('$lib/import/sheet');
const { parseTable } = await import('$lib/import/table');
const { ImportError } = await import('./import/yamtrack');

let n = 0;
function setup() {
	const user = db()
		.insert(schema.users)
		.values({ username: `u${++n}`, displayName: 'u', passwordHash: 'x' })
		.returning()
		.get();
	const category = createCategoryFromTemplate(user.id, 'whiskey');
	return { userId: user.id, categoryId: category.id };
}

/** Applies pasted text as the table the page would send. */
const applyText = (
	userId: number,
	categoryId: number,
	text: string,
	mapping: Parameters<typeof applySheetTable>[3],
	skipped: number[]
) => applySheetTable(userId, categoryId, parseTable(text), mapping, skipped);

/** Imports the way the page does: guess the mapping, then apply it. */
function run(s: { userId: number; categoryId: number }, text: string, skipped: number[] = []) {
	const mapping = guessMapping(parseTable(text), listContext(s.userId, s.categoryId));
	return applyText(s.userId, s.categoryId, text, mapping, skipped);
}

const logCount = () => (rawDb().prepare('SELECT COUNT(*) AS n FROM item_logs').get() as { n: number }).n;

function items(s: { userId: number; categoryId: number }) {
	return db()
		.select()
		.from(schema.items)
		.all()
		.filter((i) => i.userId === s.userId && i.categoryId === s.categoryId);
}

const SHEET = [
	'Whiskey Name\tCost\tDistillery\tShelf\tDaniel Sampled\tDaniel Rating',
	'Accord Stone\t$9\t\tTop\t✓\t2.5/5   Really good',
	'Black Adder Raw Cask\t$17\t\t\t\t',
	'Boann Madeira Cask Finish\t$8\t\t\t✓\t4.5/5   Madeira finish'
].join('\n');

describe('spreadsheet import', () => {
	it('creates items with fields and status, puts rating and notes on logs, and adds a new field for the extra column', () => {
		const s = setup();
		const r = run(s, SHEET);
		// The two rated rows have no date, so each gets a log dated today holding its rating and notes
		expect(r).toMatchObject({ created: 3, updated: 0, logs: 2, newFields: ['Shelf'] });

		const rows = Object.fromEntries(items(s).map((i) => [i.title, i]));
		const accord = rows['Accord Stone'];
		expect(accord.status).toBe('tasted');
		// The rating is the average of the log it was saved on; item notes aren't written any more
		expect(accord.rating).toBe(50);
		expect(accord.notes).toBeNull();
		expect(accord.custom).toEqual({ price: 9, shelf: 'Top' });
		const accordLogs = getItemDetail(s.userId, accord.id).logs;
		expect(accordLogs).toHaveLength(1);
		expect(accordLogs[0]).toMatchObject({ rating: 50, notes: 'Really good' });
		expect(accordLogs[0].date).toBe(localDay(Date.now()));
		expect(rows['Black Adder Raw Cask'].status).toBe('wishlist');
		expect(rows['Black Adder Raw Cask'].rating).toBeNull();
		expect(getItemDetail(s.userId, rows['Black Adder Raw Cask'].id).logs).toHaveLength(0);
		expect(rows['Boann Madeira Cask Finish'].rating).toBe(90);
		expect(getItemDetail(s.userId, rows['Boann Madeira Cask Finish'].id).logs[0]).toMatchObject({
			rating: 90,
			notes: 'Madeira finish'
		});

		// The new field exists on the list, ready to use
		const { itemFields } = getCategoryById(s.userId, s.categoryId);
		expect(itemFields.find((f) => f.key === 'shelf')).toMatchObject({ label: 'Shelf', type: 'text' });
		// And the items are searchable
		expect(getItemDetail(s.userId, accord.id).item.title).toBe('Accord Stone');
	});

	it('importing the same sheet again changes nothing', () => {
		const s = setup();
		run(s, SHEET);
		const before = items(s).map((i) => [i.title, i.status, i.rating, i.notes, JSON.stringify(i.custom)]);
		const logsBefore = logCount();
		const r = run(s, SHEET);
		// The undated rating/notes logs aren't added a second time
		expect(r).toMatchObject({ created: 0, updated: 3, logs: 0, newFields: [] });
		expect(items(s)).toHaveLength(3);
		expect(logCount()).toBe(logsBefore);
		expect(items(s).map((i) => [i.title, i.status, i.rating, i.notes, JSON.stringify(i.custom)])).toEqual(
			before
		);
	});

	it('blank cells never erase what is there, and an existing status is not downgraded', () => {
		const s = setup();
		run(s, SHEET);
		// Same bottles, now with the cells emptied out
		run(
			s,
			'Whiskey Name\tCost\tDaniel Sampled\tDaniel Rating\nAccord Stone\t\t\t\nBlack Adder Raw Cask\t\t✓\t'
		);
		const rows = Object.fromEntries(items(s).map((i) => [i.title, i]));
		expect(rows['Accord Stone'].status).toBe('tasted'); // blank sampled cell: kept
		expect(rows['Accord Stone'].rating).toBe(50);
		expect(rows['Accord Stone'].custom).toMatchObject({ price: 9 });
		expect(rows['Black Adder Raw Cask'].status).toBe('tasted'); // a ✓ does update it
	});

	it('newer values win; notes go on a log, once, and the description is shared text', () => {
		const s = setup();
		run(s, 'Whiskey Name\tCost\tNotes\tDescription\nAccord Stone\t$9\tfirst thoughts\tPeaty');
		const r = run(
			s,
			'Whiskey Name\tCost\tNotes\tDescription\nAccord Stone\t$12\tsecond thoughts\tVery peaty'
		);
		// The notes have no date, so the second import doesn't add another log
		expect(r.logs).toBe(0);
		const [item] = items(s);
		expect(item.custom).toMatchObject({ price: 12 });
		expect(item.notes).toBeNull();
		expect(item.description).toBe('Very peaty');
		const logs = getItemDetail(s.userId, item.id).logs;
		expect(logs.map((l) => l.notes)).toEqual(['first thoughts']);
	});

	it('a dated row with a rating and notes fills a log that is already on that day, without a second one', () => {
		const s = setup();
		run(s, 'Whiskey Name\tDate\nAccord Stone\t2026-03-04');
		const r = run(s, 'Whiskey Name\tDate\tRating\tNotes\nAccord Stone\t2026-03-04\t4/5\tLovely');
		expect(r.logs).toBe(0);
		const [item] = items(s);
		const logs = getItemDetail(s.userId, item.id).logs;
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({ date: '2026-03-04', rating: 80, notes: 'Lovely' });
		expect(item.rating).toBe(80);
	});

	it('rows can be left out, and names match without caring about case or punctuation', () => {
		const s = setup();
		const r = run(s, 'Whiskey Name\nBushmills 10-Year\nBushmills 12-Year\nBlack Bush', [1]);
		expect(r).toMatchObject({ created: 2, skipped: 1 });
		const again = run(s, 'Whiskey Name\nbushmills 10 year\nNew One');
		expect(again).toMatchObject({ created: 1, updated: 1 });
		expect(items(s)).toHaveLength(3);
	});

	it('a repeated name in the sheet updates the first row instead of making a copy', () => {
		const s = setup();
		const text = 'Whiskey Name\tCost\nAccord Stone\t$9\naccord stone\t$11';
		// Repeats are unticked on the page; ticking one still doesn't create a second item
		const r = run(s, text);
		expect(r.created + r.updated).toBe(2);
		expect(items(s)).toHaveLength(1);
		expect(items(s)[0].custom).toMatchObject({ price: 11 });
	});

	it('adds a log for each row with a date, once per date, and logs a wishlist item as done', () => {
		const s = setup();
		const text =
			'Whiskey Name\tDate\tWhere\tNose\tRating\nAccord Stone\t10/10/2026\tBar\tsmoke\t4/5\nBlack Adder\t\t\t\t';
		const r = run(s, text);
		expect(r).toMatchObject({ created: 2, logs: 1 });
		const accord = items(s).find((i) => i.title === 'Accord Stone')!;
		const detail = getItemDetail(s.userId, accord.id);
		expect(detail.logs).toHaveLength(1);
		expect(detail.logs[0]).toMatchObject({
			date: '2026-10-10',
			location: 'Bar',
			rating: 80,
			custom: { nose: 'smoke' }
		});
		expect(detail.item.lastLoggedAt).toBe('2026-10-10');
		expect(accord.status).not.toBe('wishlist'); // first status was Wishlist; a log moves it to done
		expect(items(s).find((i) => i.title === 'Black Adder')!.status).toBe('wishlist');

		expect(run(s, text)).toMatchObject({ created: 0, logs: 0 });
		expect(getItemDetail(s.userId, accord.id).logs).toHaveLength(1);
	});

	it('adds new choices to pick-one fields and links photos', () => {
		const s = setup();
		run(s, 'Whiskey Name\tType\tPhoto\nA\tbourbon\thttps://example.com/a.jpg\nB\tRye\t');
		const { itemFields } = getCategoryById(s.userId, s.categoryId);
		const type = itemFields.find((f) => f.key === 'type')!;
		expect(type.options).toContain('Rye');
		expect(type.options.filter((o) => o.toLowerCase() === 'bourbon')).toHaveLength(1);
		const a = items(s).find((i) => i.title === 'A')!;
		expect(a.custom).toEqual({ type: 'Bourbon' });
		const images = db()
			.select()
			.from(schema.images)
			.all()
			.filter((i) => i.itemId === a.id);
		expect(images).toHaveLength(1);
		expect(images[0]).toMatchObject({ kind: 'url_link', sourceUrl: 'https://example.com/a.jpg' });
		expect(a.coverImageId).toBe(images[0].id);
	});

	it('tags are added to the ones an item already has', () => {
		const s = setup();
		run(s, 'Whiskey Name\tTags\nA\tgift, peated');
		run(s, 'Whiskey Name\tTags\nA\tpeated, islay');
		const names = db()
			.select({ name: schema.tags.name })
			.from(schema.itemTags)
			.innerJoin(schema.tags, eq(schema.itemTags.tagId, schema.tags.id))
			.where(eq(schema.itemTags.itemId, items(s)[0].id))
			.all()
			.map((t) => t.name)
			.sort();
		expect(names).toEqual(['gift', 'islay', 'peated']);
	});

	it('refuses bad mappings and other people’s lists', async () => {
		const a = setup();
		const b = setup();
		const text = 'Whiskey Name\tCost\nA\t$9';
		const good = guessMapping(parseTable(text), listContext(a.userId, a.categoryId));
		expect(() => applyText(a.userId, a.categoryId, text, { ...good, targets: ['skip', 'skip'] }, [])).toThrow(
			ImportError
		);
		expect(() =>
			applyText(a.userId, a.categoryId, text, { ...good, targets: ['basic:name', 'field:nope'] }, [])
		).toThrow(ImportError);
		expect(() => applyText(a.userId, a.categoryId, 'Name only', good, [])).toThrow(ImportError);
		// Someone else's list is a 404, and nothing is written to it
		try {
			applyText(b.userId, a.categoryId, text, good, []);
			throw new Error('expected an error');
		} catch (e) {
			expect((e as { status?: number }).status).toBe(404);
		}
		expect(items(a)).toHaveLength(0);
	});

	it('imports the edited cells of a table sent from the page, not the pasted ones', () => {
		const s = setup();
		const t = parseTable(SHEET);
		const mapping = guessMapping(t, listContext(s.userId, s.categoryId));
		const edited = {
			headers: t.headers,
			rows: t.rows.map((r, i) => (i === 0 ? ['Accord Stone Cask', '$11', ...r.slice(2)] : r))
		};
		const r = applySheetTable(s.userId, s.categoryId, edited, mapping, []);
		expect(r).toMatchObject({ created: 3, updated: 0 });
		const names = items(s).map((i) => i.title);
		expect(names).toContain('Accord Stone Cask');
		expect(names).not.toContain('Accord Stone');
		expect(items(s).find((i) => i.title === 'Accord Stone Cask')?.custom).toMatchObject({ price: 11 });
	});

	it('imports a table whose first row is data', () => {
		const s = setup();
		const t = parseTable('Accord Stone\t$9\t✓\t2.5/5\nOther\t$7\t\t', false);
		const mapping = guessMapping(t, listContext(s.userId, s.categoryId));
		applySheetTable(s.userId, s.categoryId, t, mapping, []);
		expect(
			items(s)
				.map((i) => i.title)
				.sort()
		).toEqual(['Accord Stone', 'Other']);
	});

	it('rejects malformed, ragged and oversized tables and writes nothing', () => {
		const s = setup();
		const t = parseTable(SHEET);
		const mapping = guessMapping(t, listContext(s.userId, s.categoryId));
		const bad: unknown[] = [
			'nope',
			{ headers: t.headers },
			{ headers: t.headers, rows: [['only one cell']] },
			{ headers: t.headers, rows: [t.headers.map(() => 5)] },
			{ headers: t.headers, rows: Array.from({ length: 5001 }, () => t.headers.map(() => 'x')) },
			{ headers: Array.from({ length: 201 }, (_, i) => `c${i}`), rows: [[]] },
			{ headers: t.headers, rows: [] }
		];
		for (const b of bad) {
			expect(() => applySheetTable(s.userId, s.categoryId, b, mapping, [])).toThrow(ImportError);
		}
		// The mapping is still checked against the table's width
		expect(() =>
			applySheetTable(s.userId, s.categoryId, { headers: ['Name'], rows: [['A']] }, mapping, [])
		).toThrow(ImportError);
		expect(items(s)).toHaveLength(0);
	});

	it('a rejected mapping creates no items and no fields', () => {
		const s = setup();
		const text = 'Whiskey Name\tShelf\nA\tTop';
		const good = guessMapping(parseTable(text), listContext(s.userId, s.categoryId));
		// "Where" without a Date column is refused before anything is written
		expect(() =>
			applyText(s.userId, s.categoryId, text, { ...good, targets: ['basic:name', 'log:where'] }, [])
		).toThrow(ImportError);
		expect(items(s)).toHaveLength(0);
		expect(getCategoryById(s.userId, s.categoryId).itemFields.some((f) => f.key === 'shelf')).toBe(false);
	});

	it('a status cell mapped to No status gives a new item no status', () => {
		const s = setup();
		const mapping = {
			targets: ['basic:name', 'basic:status'],
			statusMap: { '': 'wishlist', nope: '' },
			ratingMax: null,
			ratingNotes: false
		};
		applyText(s.userId, s.categoryId, 'Whiskey Name\tStatus\nA\tnope', mapping, []);
		expect(items(s)[0].status).toBeNull();
	});

	it('a No unticks an item, an empty cell does not, and false is never stored', () => {
		const s = setup();
		addFieldDefinition(s.categoryId, { label: 'Opened', type: 'boolean', scope: 'item' });
		run(s, 'Whiskey Name\tOpened\tCost\nA\tyes\t$9\nB\tyes\t$9');
		run(s, 'Whiskey Name\tOpened\nA\tno\nB\t\nC\tno');
		const by = Object.fromEntries(items(s).map((i) => [i.title, i.custom]));
		expect(by.A).toEqual({ price: 9 });
		expect(by.B).toEqual({ price: 9, opened: true });
		expect(by.C).toEqual({});
	});

	it('saves one choice for two capitalisations, and adds choices to log fields', () => {
		const s = setup();
		addFieldDefinition(s.categoryId, { label: 'Glass', type: 'multiselect', scope: 'log' });
		const r = run(
			s,
			'Whiskey Name\tType\tDate\tGlass\nA\tScotch\t2026-01-01\tCopita\nB\tscotch\t2026-01-02\tcopita, Tumbler'
		);
		expect(r.addedChoices).toBe(3);
		const { itemFields, logFields } = getCategoryById(s.userId, s.categoryId);
		const type = itemFields.find((f) => f.key === 'type')!;
		expect(type.options.filter((o) => o.toLowerCase() === 'scotch')).toEqual(['Scotch']);
		expect(logFields.find((f) => f.key === 'glass')!.options).toEqual(['Copita', 'Tumbler']);
		expect(items(s).map((i) => i.custom.type)).toEqual(['Scotch', 'Scotch']);
	});

	it('does not add a log choice for a value that was not saved', () => {
		const s = setup();
		addFieldDefinition(s.categoryId, { label: 'Glass', type: 'select', scope: 'log' });
		run(s, 'Whiskey Name\tDate\nA\t2026-01-01');
		// The day already has a log, which keeps what it has
		const r = run(s, 'Whiskey Name\tDate\tGlass\nA\t2026-01-01\tCopita');
		expect(r).toMatchObject({ logs: 0, addedChoices: 0 });
		const { logFields } = getCategoryById(s.userId, s.categoryId);
		expect(logFields.find((f) => f.key === 'glass')!.options).toEqual([]);
	});
});
