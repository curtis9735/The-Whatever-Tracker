import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-openlibrary-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { searchBooks, bookDetails, bookByIsbn, findBook, isBookBarcode, workId, coverUrl } =
	await import('./openlibrary');
const { db, schema } = await import('../db');
const { createCategoryFromTemplate } = await import('../services/categories');
const { getItem } = await import('../services/items');
const { addFromProvider } = await import('../services/provider-items');

afterEach(() => vi.unstubAllGlobals());

/** Replaces fetch with canned answers keyed by a substring of the URL; records what was asked */
function stubFetch(routes: Record<string, unknown | null>) {
	const calls: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string | URL) => {
			const u = String(url);
			calls.push(u);
			const hit = Object.keys(routes).find((k) => u.includes(k));
			const body = hit === undefined ? null : routes[hit];
			if (body === null) return new Response('not found', { status: 404 });
			return new Response(JSON.stringify(body), { status: 200 });
		})
	);
	return calls;
}

const dune = {
	key: '/works/OL893415W',
	title: 'Dune',
	author_name: ['Frank Herbert'],
	first_publish_year: 1965,
	cover_i: 12345,
	isbn: ['9780441172719'],
	number_of_pages_median: 612,
	subject: ['Science fiction', 'Deserts']
};

describe('Open Library', () => {
	it('parses search results into work ids, authors and cover links', async () => {
		const calls = stubFetch({
			'search.json': { docs: [dune, { key: '/authors/OL1A', title: 'Not a work' }, { title: 'No key' }] }
		});
		const r = await searchBooks('dune frank');
		expect(r).toEqual([
			{
				provider: 'openlibrary',
				kind: 'book',
				kindKey: 'openlibrary:book',
				id: 'OL893415W',
				title: 'Dune',
				year: '1965',
				subtitle: 'Frank Herbert',
				imageUrl: 'https://covers.openlibrary.org/b/id/12345-M.jpg',
				url: 'https://openlibrary.org/works/OL893415W'
			}
		]);
		expect(calls[0]).toContain('limit=20');
		expect(calls[0]).toContain('q=dune+frank');
	});

	it('builds details from the work record plus the search row', async () => {
		stubFetch({
			'/works/OL893415W.json': {
				title: 'Dune',
				description: {
					type: '/type/text',
					value: 'A desert planet.\r\n----------\nSource: [wiki](http://x)'
				},
				subjects: ['Science fiction', 'Deserts', 'Science fiction'],
				covers: [-1, 999]
			},
			'search.json': { docs: [dune] }
		});
		const d = await bookDetails('/works/OL893415W');
		expect(d.id).toBe('OL893415W');
		expect(d.title).toBe('Dune');
		expect(d.subtitle).toBe('Frank Herbert');
		expect(d.description).toBe('A desert planet.');
		expect(d.genres).toEqual(['Science fiction', 'Deserts']);
		expect(d.largeImageUrl).toBe(coverUrl(12345, 'L'));
		expect(d.facts).toEqual([
			{ label: 'Author', value: 'Frank Herbert' },
			{ label: 'First published', value: '1965' },
			{ label: 'Pages', value: '612' },
			{ label: 'Subjects', value: 'Science fiction, Deserts' }
		]);
		await expect(bookDetails('nonsense')).rejects.toThrow('Bad Open Library id');
	});

	it('looks up an ISBN through the edition to its work', async () => {
		stubFetch({
			'/isbn/9780441172719.json': {
				title: 'Dune (edition)',
				works: [{ key: '/works/OL893415W' }],
				number_of_pages: 540
			},
			'search.json': { docs: [dune] }
		});
		const b = await bookByIsbn('978-0-441-17271-9');
		expect(b).toMatchObject({ id: 'OL893415W', title: 'Dune', author: 'Frank Herbert', pages: 540 });
		stubFetch({});
		expect(await bookByIsbn('9781111111111')).toBeNull();
		expect(await bookByIsbn('not an isbn')).toBeNull();
	});

	it('findBook tries ISBN-13, then ISBN-10, then title and author', async () => {
		const calls = stubFetch({
			'/isbn/9780000000001.json': null,
			'/isbn/0000000019.json': null,
			'search.json': { docs: [{ ...dune, title: 'Dune Messiah', key: '/works/OL1W' }, dune] }
		});
		const hit = await findBook({
			isbn13: '9780000000001',
			isbn: '0000000019',
			title: 'Dune',
			author: 'Frank Herbert'
		});
		expect(hit?.id).toBe('OL893415W');
		const paths = calls.map((c) => new URL(c).pathname);
		expect(paths.slice(0, 3)).toEqual(['/isbn/9780000000001.json', '/isbn/0000000019.json', '/search.json']);
		expect(new URL(calls[2]).searchParams.get('author')).toBe('Frank Herbert');
	});

	it('findBook stops at the first ISBN hit and returns null for a wrong author', async () => {
		const calls = stubFetch({
			'/isbn/9780441172719.json': { title: 'Dune', works: [{ key: '/works/OL893415W' }] },
			'search.json': { docs: [dune] }
		});
		const hit = await findBook({ isbn13: '9780441172719', isbn: '0441172717', title: 'x' });
		expect(hit?.id).toBe('OL893415W');
		expect(calls.some((c) => c.includes('/isbn/0441172717'))).toBe(false);

		stubFetch({ 'search.json': { docs: [dune] } });
		expect(await findBook({ title: 'Dune', author: 'Jane Austen' })).toBeNull();
		expect(await findBook({ title: '' })).toBeNull();
	});

	it('recognizes book barcodes and work keys', () => {
		expect(isBookBarcode('9780441172719')).toBe(true);
		expect(isBookBarcode('5000112637922')).toBe(false);
		expect(workId('/works/OL45883W')).toBe('OL45883W');
	});

	it('creating an item from a book result stores the right provider fields', async () => {
		stubFetch({
			'/works/OL893415W.json': { title: 'Dune', description: 'A desert planet.', subjects: ['Deserts'] },
			'search.json': { docs: [dune] },
			'covers.openlibrary.org': null
		});
		const user = db()
			.insert(schema.users)
			.values({ username: 'reader', displayName: 'Reader', passwordHash: 'x' })
			.returning()
			.get();
		const list = createCategoryFromTemplate(user.id, 'books');
		expect(list.providerKinds).toEqual(['openlibrary:book']);
		expect(list.statuses.map((s) => s.key)).toEqual(['want-to-read', 'reading', 'read', 'did-not-finish']);
		const r = await addFromProvider(user.id, {
			provider: 'openlibrary',
			kind: 'book',
			id: 'OL893415W',
			categoryId: list.id,
			status: 'reading',
			rating: null,
			logDate: null
		});
		const item = getItem(user.id, r.id);
		expect(item).toMatchObject({
			title: 'Dune',
			subtitle: 'Frank Herbert',
			description: 'A desert planet.',
			status: 'reading',
			provider: 'openlibrary',
			providerKind: 'book',
			providerId: 'OL893415W',
			externalUrl: 'https://openlibrary.org/works/OL893415W'
		});
		expect(item.metadata).toMatchObject({
			year: '1965',
			genres: expect.arrayContaining(['Deserts']),
			imageUrl: 'https://covers.openlibrary.org/b/id/12345-L.jpg'
		});
	});
});
