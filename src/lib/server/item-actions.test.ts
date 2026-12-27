import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-item-actions-'));
	return {
		env: {
			DATA_DIR: dir,
			MIGRATIONS_DIR: path.resolve('drizzle'),
			TMDB_API_KEY: 'abcdef0123456789abcdef0123456789',
			SETLISTFM_API_KEY: 'abcdef0123456789abcdef0123456789'
		}
	};
});

const { db, schema } = await import('./db');
const { createCategoryFromTemplate } = await import('./services/categories');
const items = await import('./services/items');
const { actions: itemActions } = await import('../../routes/(app)/items/[id]/+page.server');
const { actions: logActions } = await import('../../routes/(app)/logs/[id]/edit/+page.server');

let n = 0;
function setup(template = 'concerts') {
	const user = db()
		.insert(schema.users)
		.values({ username: `user${++n}`, displayName: 'Daniel', passwordHash: 'x' })
		.returning()
		.get();
	const list = createCategoryFromTemplate(user.id, template);
	const item = items.createItem(user.id, { categoryId: list.id, title: 'The National' });
	return { user, list, item };
}

/** Calls a form action the way SvelteKit would; a redirect comes back as what was thrown */
async function run(action: unknown, userId: number, id: number, fields: [string, string | Blob][]) {
	const form = new FormData();
	for (const [k, v] of fields) form.append(k, v);
	try {
		return await (action as (e: unknown) => Promise<unknown>)({
			locals: { user: { id: userId } },
			params: { id: String(id) },
			request: new Request('http://localhost/', { method: 'POST', body: form })
		});
	} catch (e) {
		if ((e as { status?: number }).status === 303) return e;
		throw e;
	}
}

const stored = (id: number) =>
	db().select().from(schema.itemLogs).where(eq(schema.itemLogs.id, id)).get()!.external;

const setlist = { id: 'abc123', venue: 'Red Rocks', city: 'Morrison', date: '2024-06-01', songs: [] };

afterEach(() => vi.unstubAllGlobals());

describe('editing a log keeps its hidden data', () => {
	const save = async (external: Record<string, unknown> | null, posted: string) => {
		const { user, item } = setup();
		const log = items.addLog(user.id, item.id, { date: '2024-06-01', external }, []);
		await run(logActions.save, user.id, log.id, [
			['log_date', '2024-06-01'],
			['log_notes', 'changed'],
			['log_external', posted]
		]);
		return stored(log.id);
	};

	it('keeps import markers when no show is chosen', async () => {
		expect(await save({ undated: true, offlineId: 'x1' }, '')).toEqual({ undated: true, offlineId: 'x1' });
	});

	it('adds a chosen setlist next to them', async () => {
		expect(await save({ imported: 'sheet' }, JSON.stringify({ setlist }))).toEqual({
			imported: 'sheet',
			setlist
		});
	});

	it('replaces only the setlist', async () => {
		const other = { ...setlist, id: 'def456' };
		expect(await save({ undated: true, setlist }, JSON.stringify({ setlist: other }))).toEqual({
			undated: true,
			setlist: other
		});
	});

	it('removes only the setlist', async () => {
		expect(await save({ lastfm: { plays: 3 }, setlist }, '')).toEqual({ lastfm: { plays: 3 } });
	});

	it('stores nothing as null', async () => {
		expect(await save({ setlist }, '')).toBeNull();
		expect(await save(null, '')).toBeNull();
	});
});

describe('adding several photos', () => {
	const good = 'https://example.com/a.jpg';
	const png = () => new File(['not an image'], 'a.png', { type: 'image/png' });

	it('counts as saved when at least one was, and still says what failed', async () => {
		const { user, item } = setup();
		const result = await run(itemActions.addImages, user.id, item.id, [
			['img_files', png()],
			['img_url', good],
			['img_link_only', 'on']
		]);
		expect(result).toMatchObject({ imagesAdded: true, imageError: expect.any(String) });
		expect(items.getItemDetail(user.id, item.id).images).toHaveLength(1);
	});

	it('fails when none was saved, saying how many', async () => {
		const { user, item } = setup();
		const result = await run(itemActions.addImages, user.id, item.id, [
			['img_files', png()],
			['img_files', png()]
		]);
		expect(result).toMatchObject({ status: 400 });
		expect((result as { data: { imageError: string } }).data.imageError).toMatch(/^2 photos /);
	});

	it('says how many failed when some were saved', async () => {
		const { user, item } = setup();
		const result = await run(itemActions.addImages, user.id, item.id, [
			['img_files', png()],
			['img_files', png()],
			['img_url', good],
			['img_link_only', 'on']
		]);
		expect((result as { imageError: string }).imageError).toMatch(/^2 photos /);
	});
});

describe('provider failures', () => {
	const refuse = () =>
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{}', { status: 401 }))
		);

	it('refresh says why it failed', async () => {
		const { user, item } = setup('movies');
		db()
			.update(schema.items)
			.set({ provider: 'tmdb', providerKind: 'movie', providerId: '603' })
			.where(eq(schema.items.id, item.id))
			.run();
		refuse();
		const result = (await run(itemActions.refresh, user.id, item.id, [])) as { data: { message: string } };
		expect(result.data.message).toMatch(/rejected the API key/);
	});

	it('a failed setlist update is reported for that log', async () => {
		const { user, item } = setup();
		const log = items.addLog(user.id, item.id, { date: '2024-06-01', external: { setlist } }, []);
		refuse();
		const result = await run(itemActions.refreshSetlist, user.id, item.id, [['logId', String(log.id)]]);
		expect(result).toMatchObject({
			status: 502,
			data: { setlistError: expect.stringMatching(/setlist\.fm/), setlistLogId: log.id }
		});
	});
});
