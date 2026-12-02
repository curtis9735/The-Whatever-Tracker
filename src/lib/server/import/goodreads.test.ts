import { strToU8, zipSync } from 'fflate';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-gr-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, schema } = await import('../db');
const { createCategoryFromTemplate } = await import('../services/categories');
const { parseGoodreads, resolveGoodreads, cleanReview, bookTitle } = await import('./goodreads');
const { applyPlan, kindsOf, previewPlan, resolveOptions } = await import('./plan');
const { readUploads } = await import('./zip');
const { ImportError } = await import('./yamtrack');

const HEADER =
	'Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies';

const CSV = [
	HEADER,
	// Read, rated, reviewed over two lines with <br/>, ISBNs wrapped, two shelves besides read
	'1,"Dune (Dune, #1)",Frank Herbert,"Herbert, Frank",,"=""0441172717""","=""9780441172719""",5,4.2,Ace,Paperback,612,2005,1965,2021/03/04,2021/01/01,"read, sci-fi, favorites","read (#1), sci-fi (#2)",read,"Loved it.<br/><br/>A &amp; B<br />Second line",,"Lent to Sam",2,1',
	// Reading now, no ISBN at all
	'2,Piranesi,Susanna Clarke,"Clarke, Susanna",,"=""""","=""""",0,4.1,Bloomsbury,Hardcover,272,2020,2020,,2022/05/05,currently-reading,currently-reading (#1),currently-reading,,,,0,0',
	// To-read, only an ISBN-10, a Kindle edition
	'3,Hyperion,Dan Simmons,"Simmons, Dan",,"=""0553283685""","=""""",0,4.2,Bantam,Kindle Edition,482,1990,1989,,2022/06/06,"to-read, sci-fi","to-read (#1), sci-fi (#2)",to-read,,,,0,0',
	// A custom exclusive shelf with a Date Read counts as read; found by title and author only
	'4,Gone Girl,Gillian Flynn,"Flynn, Gillian",,"=""""","=""""",3,4.0,Crown,Audible Audio,415,2012,2012,2019/12/31,2019/12/01,thrillers,thrillers (#1),thrillers,,,,1,0',
	// A custom exclusive shelf without a date counts as to-read
	'5,Maybe Someday,An Author,"Author, An",,"=""""","=""""",0,3.0,,,100,2001,,,2020/01/01,someday,someday (#1),someday,,,,0,0',
	// Read, but with no Date Read, and a book Open Library does not have
	'6,Obscure Pamphlet,Nobody Known,"Known, Nobody",,"=""""","=""""",4,3.0,,Paperback,30,1999,1999,,2020/02/02,read,read (#1),read,"Short.",,,1,0'
].join('\n');

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
let asked: string[] = [];

const doc = (key: string, title: string, author: string, extra: object = {}) => ({
	key: `/works/${key}`,
	title,
	author_name: [author],
	first_publish_year: 1965,
	cover_i: 77,
	number_of_pages_median: 300,
	...extra
});

beforeEach(() => {
	asked = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const url = new URL(String(input));
			asked.push(url.pathname + url.search);
			if (url.pathname === '/isbn/9780441172719.json')
				return json({ title: 'Dune', works: [{ key: '/works/OL893415W' }] });
			// Hyperion is only known by its ISBN-10
			if (url.pathname === '/isbn/0553283685.json')
				return json({ title: 'Hyperion', works: [{ key: '/works/OL1W' }] });
			if (url.pathname.startsWith('/isbn/')) return new Response('nope', { status: 404 });
			if (url.pathname === '/search.json') {
				const q = url.searchParams.get('q') ?? '';
				const title = url.searchParams.get('title');
				if (q === 'key:/works/OL893415W') return json({ docs: [doc('OL893415W', 'Dune', 'Frank Herbert')] });
				if (q === 'key:/works/OL1W')
					return json({ docs: [doc('OL1W', 'Hyperion', 'Dan Simmons', { first_publish_year: 1989 })] });
				if (title === 'Piranesi')
					return json({ docs: [doc('OL2W', 'Piranesi', 'Susanna Clarke', { first_publish_year: 2020 })] });
				if (title === 'Gone Girl')
					return json({
						docs: [
							doc('OL3W', 'Gone Girl', 'Someone Else'),
							doc('OL4W', 'Gone Girl', 'Gillian Flynn', { first_publish_year: 2012 })
						]
					});
				if (title === 'Maybe Someday') return json({ docs: [doc('OL5W', 'Maybe Someday', 'An Author')] });
				return json({ docs: [] });
			}
			return new Response('{}', { status: 404 });
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
function newUser() {
	return db()
		.insert(schema.users)
		.values({ username: `gr${++n}`, displayName: 'u', passwordHash: 'x' })
		.returning()
		.get().id;
}

const parsed = () => parseGoodreads([{ name: 'goodreads_library_export.csv', text: CSV }]);

describe('parseGoodreads', () => {
	const books = parsed().books;
	const by = Object.fromEntries(books.map((b) => [b.title, b]));

	it('reads every row, unwrapping the ISBN cells', () => {
		expect(books).toHaveLength(6);
		expect(by['Dune (Dune, #1)']).toMatchObject({ isbn: '0441172717', isbn13: '9780441172719' });
		expect(by.Piranesi).toMatchObject({ isbn: null, isbn13: null });
		expect(by.Hyperion).toMatchObject({ isbn: '0553283685', isbn13: null });
	});

	it('turns shelves into statuses, and the other shelves into tags', () => {
		expect(books.map((b) => b.status)).toEqual(['done', 'active', 'planned', 'done', 'planned', 'done']);
		expect(by['Dune (Dune, #1)'].tags).toEqual(['sci-fi', 'favorites']);
		expect(by.Hyperion.tags).toEqual(['sci-fi']);
		expect(by['Gone Girl'].tags).toEqual(['thrillers']);
		expect(by.Piranesi.tags).toEqual([]);
	});

	it('converts ratings (stars to 0-100), dates, years, formats and counts', () => {
		expect(by['Dune (Dune, #1)']).toMatchObject({
			rating: 100,
			dateRead: '2021-03-04',
			year: 1965,
			format: 'Paperback',
			readCount: 2
		});
		expect(by.Piranesi.rating).toBeNull(); // 0 stars
		expect(by['Gone Girl']).toMatchObject({ rating: 60, format: 'Audiobook', dateRead: '2019-12-31' });
		expect(by.Hyperion.format).toBe('Ebook');
		expect(by.Piranesi.format).toBe('Hardcover');
		expect(by['Maybe Someday'].format).toBeNull();
	});

	it('cleans reviews: <br/> to line breaks, entities decoded, private notes kept apart', () => {
		expect(by['Dune (Dune, #1)'].review).toBe('Loved it.\n\nA & B\nSecond line');
		expect(by['Dune (Dune, #1)'].notes).toBe('Lent to Sam');
		expect(cleanReview('a<br>b<i>c</i>')).toBe('a\nbc');
		expect(cleanReview('  ')).toBeNull();
		expect(bookTitle('Dune (Dune, #1)')).toBe('Dune');
		expect(bookTitle('Heart (of Darkness)')).toBe('Heart (of Darkness)');
	});

	it('takes a quoted review with a real newline, and the CSV inside a ZIP', () => {
		const csv = `${HEADER}\n9,Multi,A B,"B, A",,"=""""","=""""",2,3,,,1,2000,2000,2020/01/02,2020/01/01,read,read (#1),read,"line one\nline two",,,1,0`;
		const zip = zipSync({ 'export/goodreads_library_export.csv': strToU8(csv), 'readme.txt': strToU8('x') });
		const p = parseGoodreads(readUploads([{ name: 'goodreads.zip', bytes: zip }]));
		expect(p.books[0].review).toBe('line one\nline two');
		expect(p.books[0].rating).toBe(40);
	});

	it('refuses files that are not a Goodreads export', () => {
		expect(() => parseGoodreads([{ name: 'x.csv', text: 'a,b\n1,2' }])).toThrow(ImportError);
		expect(() =>
			parseGoodreads([{ name: 'diary.csv', text: 'Date,Name,Year,Rating\n2020-01-01,Dune,2021,4' }])
		).toThrow(ImportError);
	});
});

describe('resolveGoodreads', () => {
	it('matches by ISBN-13, then ISBN-10, then title and author, and leaves the rest', async () => {
		const plan = await resolveGoodreads(parsed());
		const by = Object.fromEntries(plan.items.map((i) => [i.sourceTitle, i]));
		expect(by['Dune (Dune, #1)'].ref).toEqual({
			provider: 'openlibrary',
			providerKind: 'book',
			providerId: 'OL893415W'
		});
		expect(by['Dune (Dune, #1)'].externalUrl).toContain('OL893415W');
		expect(by.Hyperion.ref?.providerId).toBe('OL1W');
		expect(by.Piranesi.ref?.providerId).toBe('OL2W');
		// The other author's Gone Girl is skipped
		expect(by['Gone Girl'].ref?.providerId).toBe('OL4W');
		expect(by['Obscure Pamphlet'].ref).toBeNull();
		expect(asked).toContain('/isbn/0553283685.json');
		// ISBN-13 was tried first for Dune, and the ISBN-10 was never needed
		expect(asked).toContain('/isbn/9780441172719.json');
		expect(asked).not.toContain('/isbn/0441172717.json');
		// The series is dropped from the title that is searched
		expect(asked.some((a) => a.includes('title=Piranesi'))).toBe(true);
	});

	it('builds statuses, logs, ratings, notes and warnings', async () => {
		const plan = await resolveGoodreads(parsed());
		const by = Object.fromEntries(plan.items.map((i) => [i.sourceTitle, i]));
		const dune = by['Dune (Dune, #1)'];
		expect(dune).toMatchObject({
			kind: 'book',
			title: 'Dune',
			subtitle: 'Frank Herbert',
			status: 'done',
			rating: 100,
			tags: ['sci-fi', 'favorites'],
			custom: { format: 'Paperback' }
		});
		// The review sits on the dated log; the private note on the book
		expect(dune.logs).toEqual([
			{ date: '2021-03-04', rating: 100, notes: 'Loved it.\n\nA & B\nSecond line' }
		]);
		expect(dune.notes).toBe('Lent to Sam');
		expect(by.Piranesi.status).toBe('active');
		expect(by.Hyperion).toMatchObject({ status: 'planned', planned: true, done: false });
		expect(by['Maybe Someday'].status).toBe('planned');
		// No date: the review is the book's note, and there is no log
		expect(by['Obscure Pamphlet']).toMatchObject({ status: 'done', logs: [], notes: 'Short.', rating: 80 });
		expect(plan.warnings.join(' ')).toMatch(/1 books were read more than once/);
	});
});

describe('importing a Goodreads plan', () => {
	const itemsOf = (userId: number) =>
		db().select().from(schema.items).where(eq(schema.items.userId, userId)).all();
	const logsOf = (userId: number, itemId: number) =>
		db()
			.select()
			.from(schema.itemLogs)
			.where(and(eq(schema.itemLogs.userId, userId), eq(schema.itemLogs.itemId, itemId)))
			.all();

	it('creates a Books list from the template when missing, with statuses, logs and tags', async () => {
		const userId = newUser();
		const plan = await resolveGoodreads(parsed());
		expect(kindsOf(plan)).toEqual(['book']);

		const preview = previewPlan(userId, plan);
		expect(preview.kinds[0]).toMatchObject({
			label: 'Books',
			items: 5,
			unmatched: 1,
			newItems: 5,
			logsAdded: 2
		});
		expect(preview.notFound.map((f) => f.title)).toEqual(['Obscure Pamphlet']);
		expect(preview.lists[0].options).toEqual([]);
		expect(preview.lists[0].newName).toBe('Books');

		const options = resolveOptions(userId, kindsOf(plan), {}, false);
		expect(options.lists.book).toBe('new');
		const first = await applyPlan(userId, plan, options);
		expect(first.createdLists).toEqual(['Books']);
		expect(first.skippedUnmatched).toBe(1);

		const items = itemsOf(userId);
		expect(items).toHaveLength(5);
		const by = (id: string) => items.find((i) => i.providerId === id)!;
		const dune = by('OL893415W');
		expect(dune).toMatchObject({
			status: 'read',
			rating: 100,
			subtitle: 'Frank Herbert',
			notes: null, // personal notes live on logs now
			provider: 'openlibrary',
			providerKind: 'book',
			lastLoggedAt: '2021-03-04'
		});
		expect(dune.custom).toEqual({ format: 'Paperback' });
		expect(by('OL2W').status).toBe('reading');
		expect(by('OL1W').status).toBe('want-to-read');
		expect(by('OL5W').status).toBe('want-to-read');
		const girl = by('OL4W');
		expect(girl.status).toBe('read');
		expect(girl.rating).toBe(60);
		expect(girl.custom).toEqual({ format: 'Audiobook' });
		const logs = logsOf(userId, dune.id);
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({ date: '2021-03-04', rating: 100 });
		expect(logs[0].notes).toContain('A & B');
		// The private note goes on the same log, under the review
		expect(logs[0].notes).toContain('Lent to Sam');
		expect(logs[0].external).toEqual({ imported: 'goodreads' });
		const tags = db()
			.select({ name: schema.tags.name })
			.from(schema.itemTags)
			.innerJoin(schema.tags, eq(schema.itemTags.tagId, schema.tags.id))
			.where(eq(schema.itemTags.itemId, dune.id))
			.all();
		expect(tags.map((t) => t.name).sort()).toEqual(['favorites', 'sci-fi']);

		// Importing again adds nothing
		const again = await applyPlan(userId, plan, options);
		expect(again.createdLists).toEqual(['Books']); // 'new' is asked for again, as with any import
		const second = await applyPlan(userId, plan, resolveOptions(userId, kindsOf(plan), {}, false));
		expect(second.createdLists).toEqual([]);
		expect(second.kinds[0]).toMatchObject({ newItems: 0, logsAdded: 0, ratings: 0, logsSkipped: 2 });
		expect(logsOf(userId, dune.id)).toHaveLength(1);
	});

	it('uses an existing Books list, never overwrites, and moves a want-to-read book on', async () => {
		const userId = newUser();
		const books = createCategoryFromTemplate(userId, 'books');
		db()
			.insert(schema.items)
			.values([
				{
					userId,
					categoryId: books.id,
					title: 'Dune',
					status: 'did-not-finish',
					rating: 20,
					custom: {},
					provider: 'openlibrary',
					providerKind: 'book',
					providerId: 'OL893415W'
				},
				{
					userId,
					categoryId: books.id,
					title: 'Piranesi',
					status: 'want-to-read',
					custom: {},
					provider: 'openlibrary',
					providerKind: 'book',
					providerId: 'OL2W'
				}
			])
			.run();
		const plan = await resolveGoodreads(parsed());
		const options = resolveOptions(userId, kindsOf(plan), {}, false);
		expect(options.lists.book).toBe(books.id);
		await applyPlan(userId, plan, options);
		const items = itemsOf(userId);
		const dune = items.find((i) => i.providerId === 'OL893415W')!;
		expect(dune.status).toBe('did-not-finish');
		// Its rating is now the average of its logs: the imported one (the old cached 20 had no log behind it)
		expect(dune.rating).toBe(100);
		expect(logsOf(userId, dune.id)).toHaveLength(1);
		expect(items.find((i) => i.providerId === 'OL2W')!.status).toBe('reading');
		expect(items).toHaveLength(5);
	});

	it('can add the books that were not found as plain items, once, with the author under the title', async () => {
		const userId = newUser();
		const plan = await resolveGoodreads(parsed());
		const options = resolveOptions(userId, kindsOf(plan), {}, true);
		await applyPlan(userId, plan, options);
		const manual = itemsOf(userId).filter((i) => !i.provider);
		expect(manual).toHaveLength(1);
		expect(manual[0]).toMatchObject({
			title: 'Obscure Pamphlet',
			subtitle: 'Nobody Known',
			status: 'read',
			rating: 80,
			notes: null
		});
		expect(manual[0].custom).toEqual({ format: 'Paperback' });
		expect(logsOf(userId, manual[0].id)).toMatchObject([{ rating: 80, notes: 'Short.' }]);
		await applyPlan(userId, plan, resolveOptions(userId, kindsOf(plan), {}, true));
		expect(itemsOf(userId).filter((i) => !i.provider)).toHaveLength(1);
	});
});
