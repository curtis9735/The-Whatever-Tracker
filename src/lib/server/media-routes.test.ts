import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-media-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const fs = await import('node:fs');
const path = await import('node:path');
const { db, schema } = await import('./db');
const { cfg } = await import('./config');
const { createCategoryFromTemplate } = await import('./services/categories');
const { createItem } = await import('./services/items');
const { saveShares } = await import('./services/access');
const links = await import('./services/share-links');
const mediaGet = (await import('../../routes/media/[...path]/+server')).GET;
const sharedGet = (await import('../../routes/s/[token]/media/[imageId]/+server')).GET;

const person = (name: string) =>
	db()
		.insert(schema.users)
		.values({ username: name, displayName: name, passwordHash: 'x' })
		.returning()
		.get();

let n = 0;
const uuid = () => `11111111-1111-4111-8111-${String(++n).padStart(12, '0')}`;

/** An uploaded photo on an item, with its file on disk */
function photo(userId: number, itemId: number, bytes = 'webp-bytes') {
	const id = uuid();
	const rel = `u${userId}/${id}.webp`;
	const thumb = `u${userId}/t/${id}.webp`;
	for (const [r, b] of [
		[rel, bytes],
		[thumb, `${bytes}-thumb`]
	]) {
		const abs = path.join(cfg().uploadsDir, r);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, b);
	}
	const row = db()
		.insert(schema.images)
		.values({ userId, itemId, kind: 'upload', path: rel, thumbPath: thumb })
		.returning()
		.get();
	return { ...row, rel, thumb };
}

const owner = person('owner');
const viewer = person('viewer');
const outsider = person('outsider');
const list = createCategoryFromTemplate(owner.id, 'whiskey');
saveShares(owner.id, list.id, [{ userId: viewer.id, role: 'view' }]);
const secretList = createCategoryFromTemplate(owner.id, 'cheese');
const item = createItem(owner.id, { categoryId: list.id, title: 'Shared' });
const secretItem = createItem(owner.id, { categoryId: secretList.id, title: 'Secret' });
const shown = photo(owner.id, item.id);
const hidden = photo(owner.id, secretItem.id);

const ask = async (userId: number | null, rel: string, headers: Record<string, string> = {}) => {
	try {
		return await mediaGet({
			locals: { user: userId ? { id: userId } : null },
			params: { path: rel },
			request: new Request('http://x/media/' + rel, { headers })
		} as never);
	} catch (e) {
		return e as { status: number };
	}
};

describe('GET /media/[...path]', () => {
	it('serves your own files with long immutable caching', async () => {
		const r = (await ask(owner.id, hidden.rel)) as Response;
		expect(r.status).toBe(200);
		expect(r.headers.get('content-type')).toBe('image/webp');
		expect(r.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
		expect(Buffer.from(await r.arrayBuffer()).toString()).toBe('webp-bytes');
		expect(((await ask(owner.id, hidden.thumb)) as Response).status).toBe(200);
	});

	it('serves someone else’s photo on an item of a list shared with you, thumbnails too', async () => {
		expect(((await ask(viewer.id, shown.rel)) as Response).status).toBe(200);
		expect(((await ask(viewer.id, shown.thumb)) as Response).status).toBe(200);
	});

	it('hides photos on lists you cannot see', async () => {
		expect((await ask(viewer.id, hidden.rel)).status).toBe(404);
		expect((await ask(outsider.id, shown.rel)).status).toBe(404);
		expect((await ask(outsider.id, hidden.rel)).status).toBe(404);
	});

	it('answers 404 for a file that is not in the database or not on disk', async () => {
		expect((await ask(owner.id, `u${owner.id}/${uuid()}.webp`)).status).toBe(404); // own folder, no file
		expect((await ask(viewer.id, `u${owner.id}/${uuid()}.webp`)).status).toBe(404); // no row
		const ghost = photo(owner.id, item.id);
		fs.rmSync(path.join(cfg().uploadsDir, ghost.rel));
		expect((await ask(viewer.id, ghost.rel)).status).toBe(404); // row, no file
	});

	it('rejects anything that is not an upload file name, including traversal', async () => {
		const bad = [
			`u${owner.id}/../u${viewer.id}/${uuid()}.webp`,
			`u${owner.id}/../../etc/passwd`,
			`../u${owner.id}/${uuid()}.webp`,
			`u${owner.id}/%2e%2e/x.webp`,
			`u${owner.id}\\..\\${uuid()}.webp`,
			`u${owner.id}/${uuid()}.png`,
			`u${owner.id}/t/t/${uuid()}.webp`,
			`u${owner.id}/${uuid()}.webp/`,
			`u${owner.id}/not-a-uuid.webp`,
			`/u${owner.id}/${uuid()}.webp`,
			'tracker.db',
			''
		];
		for (const rel of bad) expect((await ask(owner.id, rel)).status, rel).toBe(404);
	});

	it('does not let a user-id prefix trick open a neighbour’s folder', async () => {
		// u1 must not match files of u10, u11…
		const lower = person('prefix');
		const other = photo(owner.id, secretItem.id);
		const crafted = other.rel.replace(`u${owner.id}/`, `u${owner.id}${lower.id}/`);
		expect((await ask(lower.id, crafted)).status).toBe(404);
	});

	it('answers 304 to a matching ETag, and only after the access check', async () => {
		const etag = `"${shown.rel.split('/').pop()}"`;
		const r = (await ask(viewer.id, shown.rel, { 'if-none-match': etag })) as Response;
		expect(r.status).toBe(304);
		expect((await ask(outsider.id, shown.rel, { 'if-none-match': etag })).status).toBe(404);
	});
});

describe('GET /s/[token]/media/[imageId]', () => {
	const NOW = Date.now();
	const { token } = links.createShareLink(owner.id, list.id, NOW);
	const get = async (t: string, imageId: string, query = '', headers: Record<string, string> = {}) => {
		try {
			return await sharedGet({
				params: { token: t, imageId },
				url: new URL(`http://x/s/${t}/media/${imageId}${query}`),
				request: new Request('http://x/', { headers })
			} as never);
		} catch (e) {
			return e as { status: number };
		}
	};

	it('serves the full photo or its thumbnail, with short private caching', async () => {
		const full = (await get(token, String(shown.id))) as Response;
		expect(full.status).toBe(200);
		expect(full.headers.get('cache-control')).toBe('private, max-age=3600');
		expect(Buffer.from(await full.arrayBuffer()).toString()).toBe('webp-bytes');
		const thumb = (await get(token, String(shown.id), '?size=thumb')) as Response;
		expect(Buffer.from(await thumb.arrayBuffer()).toString()).toBe('webp-bytes-thumb');
		// Anything else in ?size means the full photo
		const odd = (await get(token, String(shown.id), '?size=huge')) as Response;
		expect(Buffer.from(await odd.arrayBuffer()).toString()).toBe('webp-bytes');
	});

	it('answers 304 to a matching ETag with the same caching', async () => {
		const etag = `"${shown.rel.split('/').pop()}"`;
		const r = (await get(token, String(shown.id), '', { 'if-none-match': etag })) as Response;
		expect(r.status).toBe(304);
		expect(r.headers.get('cache-control')).toBe('private, max-age=3600');
	});

	it('does not serve photos of other lists, even the same owner’s', async () => {
		expect((await get(token, String(hidden.id))).status).toBe(404);
	});

	it('refuses unknown, malformed and wrong tokens', async () => {
		for (const t of ['', 'short', 'z'.repeat(43), token.slice(1) + 'A', token.toUpperCase()])
			expect((await get(t, String(shown.id))).status, t).toBe(404);
	});

	it('refuses image ids that are not plain digits', async () => {
		for (const id of ['abc', '1.5', '-1', '1e2', ' 1', '0x1', `${shown.id}/..`, ''])
			expect((await get(token, id)).status, id).toBe(404);
	});

	it('stops serving once the link has expired, and once it is turned off', async () => {
		const fresh = createCategoryFromTemplate(owner.id, 'wine');
		const wineItem = createItem(owner.id, { categoryId: fresh.id, title: 'Wine' });
		const img = photo(owner.id, wineItem.id);
		const link = links.createShareLink(owner.id, fresh.id);
		expect(((await get(link.token, String(img.id))) as Response).status).toBe(200);

		links.setShareExpiry(owner.id, fresh.id, Date.now() - 1000);
		expect((await get(link.token, String(img.id))).status).toBe(404);
		links.setShareExpiry(owner.id, fresh.id, Date.now() + 60_000);
		expect(((await get(link.token, String(img.id))) as Response).status).toBe(200);

		links.turnOffShareLink(owner.id, fresh.id);
		expect((await get(link.token, String(img.id))).status).toBe(404);
		// A new link replaces the old token
		const next = links.createShareLink(owner.id, fresh.id);
		expect((await get(link.token, String(img.id))).status).toBe(404);
		expect(((await get(next.token, String(img.id))) as Response).status).toBe(200);
	});
});
