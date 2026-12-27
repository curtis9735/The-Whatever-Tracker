import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-list-page-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, schema } = await import('./db');
const { createCategoryFromTemplate, getCategoryById } = await import('./services/categories');
const { addLog, createItem } = await import('./services/items');
const { load } = await import('../../routes/(app)/c/[slug]/+page.server');

const user = db()
	.insert(schema.users)
	.values({ username: 'owner', displayName: 'Owner', passwordHash: 'x' })
	.returning()
	.get();
const whiskey = createCategoryFromTemplate(user.id, 'whiskey');
const concerts = createCategoryFromTemplate(user.id, 'concerts');
const { category: concertCat } = getCategoryById(user.id, concerts.id);

// 61 bottles: one more than a page holds
for (let i = 0; i < 61; i++) createItem(user.id, { categoryId: whiskey.id, title: `Bottle ${i}` });
const artist = createItem(user.id, { categoryId: concerts.id, title: 'Muse' });
addLog(user.id, artist.id, { date: '2023-05-01' }, concertCat.statuses);

async function open(list: { id: number }, query: string) {
	const { category } = getCategoryById(user.id, list.id);
	return (await load({
		locals: { user },
		params: { slug: category.slug },
		url: new URL(`http://x/c/${category.slug}${query}`)
	} as never)) as Exclude<Awaited<ReturnType<typeof load>>, void>;
}

describe('a page number past the end', () => {
	it('shows the real last page of the grid', async () => {
		const data = await open(whiskey, '?page=5&sort=title');
		expect(data).toMatchObject({ page: 2, total: 61 });
		expect(data.rows).toHaveLength(1);
	});

	it('shows the real last page of the Shows view', async () => {
		const data = await open(concerts, '?view=shows&page=2');
		expect(data).toMatchObject({ view: 'shows', page: 1, total: 1 });
		expect(data.shows.map((s: { artist: string }) => s.artist)).toEqual(['Muse']);
		expect(data.showYears).toEqual([{ year: '2023', count: 1 }]);
	});

	it('leaves real pages and empty results alone', async () => {
		expect(await open(whiskey, '?page=2')).toMatchObject({ page: 2, total: 61 });
		expect(await open(whiskey, '?page=3&q=nothing')).toMatchObject({ page: 3, total: 0, rows: [] });
	});
});
