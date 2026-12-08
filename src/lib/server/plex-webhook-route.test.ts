import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-plex-route-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle'), TMDB_API_KEY: 'test-key' } };
});

const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate } = await import('./services/categories');
const { createItem, getItem } = await import('./services/items');
const plex = await import('./services/plex');
const { POST } = await import('../../routes/api/plex/webhook/[token]/+server');

beforeEach(() => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const p = new URL(String(input)).pathname.replace('/3', '');
			if (/^\/movie\/\d+$/.test(p))
				return new Response(JSON.stringify({ id: 1, title: 'M', runtime: 100, release_date: '1999-03-31' }));
			return new Response('{}', { status: 404 });
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
function account() {
	const user = db()
		.insert(schema.users)
		.values({ username: `route${++n}`, displayName: `Route ${n}`, passwordHash: 'x' })
		.returning()
		.get();
	const movies = createCategoryFromTemplate(user.id, 'movies');
	const movie = createItem(user.id, {
		categoryId: movies.id,
		title: 'The Matrix',
		status: 'planning',
		provider: 'tmdb',
		providerKind: 'movie',
		providerId: '603'
	});
	return { user, movie, token: plex.enablePlex(user.id) };
}

const event = (name: string, extra: Record<string, unknown> = {}) => ({
	event: name,
	user: true,
	owner: true,
	Account: { id: 1, title: 'someone' },
	Metadata: {
		type: 'movie',
		title: 'The Matrix',
		year: 1999,
		ratingKey: `rk-${n}`,
		duration: 100 * 60_000,
		Guid: [{ id: 'tmdb://603' }]
	},
	...extra
});

const post = (token: string, body: BodyInit | null, headers: Record<string, string> = {}) =>
	POST({
		params: { token },
		request: new Request(`http://localhost/api/plex/webhook/${token}`, { method: 'POST', headers, body })
	} as never);
const json = (b: unknown) => ({ body: JSON.stringify(b), headers: { 'content-type': 'application/json' } });
const eventsOf = (userId: number) => plex.plexView(userId).events;
const logCount = (userId: number, itemId: number) =>
	(
		rawDb()
			.prepare('SELECT COUNT(*) AS n FROM item_logs WHERE user_id = ? AND item_id = ?')
			.get(userId, itemId) as {
			n: number;
		}
	).n;

describe('Plex webhook handler', () => {
	it('answers 404 for a bad token without reading the body, even an oversized one', async () => {
		const huge = { 'content-length': String(50 * 1024 * 1024), 'content-type': 'application/json' };
		for (const t of ['nope', '', 'x'.repeat(43), '../etc/passwd']) {
			const res = await post(t, '{}', huge);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ message: 'Not found' });
		}
		// A body that was never touched stays unread
		const req = new Request('http://localhost/x', { method: 'POST', body: '{"event":"media.play"}' });
		const res = await POST({ params: { token: 'x'.repeat(43) }, request: req } as never);
		expect(res.status).toBe(404);
		expect(req.bodyUsed).toBe(false);
	});

	it('answers 413 when Content-Length is over 5 MB, before reading, for a real token', async () => {
		const a = account();
		const res = await post(a.token, '{}', { 'content-length': String(5 * 1024 * 1024 + 1) });
		expect(res.status).toBe(413);
		expect(eventsOf(a.user.id)).toHaveLength(0);
	});

	it('answers 413 for a streamed body over the limit even when Content-Length lies', async () => {
		const a = account();
		const big = new Uint8Array(5 * 1024 * 1024 + 1);
		const res = await post(a.token, big, { 'content-length': '10' });
		expect(res.status).toBe(413);
	});

	it('ignores events that are not play, pause, resume, stop or scrobble: 200 and nothing recorded', async () => {
		const a = account();
		for (const name of [
			'library.new',
			'media.rate',
			'admin.database.backup',
			'device.new',
			'media.unknown'
		]) {
			const { body, headers } = json(event(name));
			const res = await post(a.token, body, headers);
			expect(res.status, name).toBe(200);
			expect(await res.json()).toEqual({ ok: true });
		}
		await vi.waitFor(() => expect(eventsOf(a.user.id)).toHaveLength(0));
		expect(logCount(a.user.id, a.movie.id)).toBe(0);
		expect(getItem(a.user.id, a.movie.id).status).toBe('planning');
	});

	it('handles a scrobble in the background: answers 200 at once, then marks the movie watched', async () => {
		const a = account();
		plex.setPlexUsername(a.user.id, 'someone');
		const { body, headers } = json(event('media.scrobble'));
		const res = await post(a.token, body, headers);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		await vi.waitFor(() => expect(logCount(a.user.id, a.movie.id)).toBe(1));
		expect(getItem(a.user.id, a.movie.id).status).toBe('completed');
		expect(eventsOf(a.user.id)[0].result).toBe('Marked watched');
	});

	it('answers 200 for junk bodies and no body at all, changing nothing', async () => {
		const a = account();
		expect((await post(a.token, null)).status).toBe(200);
		expect((await post(a.token, 'garbage', { 'content-type': 'application/json' })).status).toBe(200);
		expect((await post(a.token, '', { 'content-type': 'multipart/form-data; boundary=zz' })).status).toBe(
			200
		);
		expect(eventsOf(a.user.id)).toHaveLength(0);
	});

	it('stops answering once the webhook is switched off', async () => {
		const a = account();
		expect((await post(a.token, null)).status).toBe(200);
		plex.disablePlex(a.user.id);
		expect((await post(a.token, null)).status).toBe(404);
	});
});
