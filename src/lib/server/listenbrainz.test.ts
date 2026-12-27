import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// No last.fm API key on purpose: ListenBrainz must not depend on it
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-listenbrainz-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const categories = await import('./services/categories');
const lb = await import('./services/listenbrainz-sync');
const lfm = await import('./services/lastfm-sync');
const { getListens, listenToScrobble, setListenbrainzMinInterval, ListenbrainzError } =
	await import('./providers/listenbrainz');

const { actions } = await import('../../routes/(app)/settings/lastfm/+page.server');

setListenbrainzMinInterval(0);

// --- A fake ListenBrainz ------------------------------------------------------------------------

interface Listen {
	uts: number;
	artist: string;
	album: string;
	track: string;
	mbid?: string;
}

const server = {
	listens: new Map<string, Listen[]>(),
	/** Every listens request made */
	requests: [] as URL[],
	hook: null as null | ((url: URL) => Response | undefined)
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const listenJson = (l: Listen) => ({
	listened_at: l.uts,
	track_metadata: {
		artist_name: l.artist,
		track_name: l.track,
		release_name: l.album,
		additional_info: {},
		mbid_mapping: l.mbid ? { release_mbid: l.mbid, caa_release_mbid: l.mbid } : {}
	}
});

function fakeListenbrainz(input: string | URL): Response {
	const url = new URL(String(input));
	server.requests.push(url);
	const hooked = server.hook?.(url);
	if (hooked) return hooked;
	const m = url.pathname.match(/^\/1\/user\/([^/]+)\/listens$/);
	if (!m) return json({ error: 'nope' }, 404);
	const user = decodeURIComponent(m[1]);
	const known = [...server.listens.keys()].find((k) => k.toLowerCase() === user.toLowerCase());
	if (!known) return json({ code: 404, error: 'Cannot find user' }, 404);
	const maxTs = url.searchParams.has('max_ts') ? Number(url.searchParams.get('max_ts')) : Infinity;
	const count = Number(url.searchParams.get('count') ?? 25);
	const list = server.listens
		.get(known)!
		.filter((l) => l.uts < maxTs)
		.sort((a, b) => b.uts - a.uts)
		.slice(0, count);
	return json({ payload: { count: list.length, listens: list.map(listenJson), user_id: known } });
}

// --- Fixtures -----------------------------------------------------------------------------------

const nowS = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
	setListenbrainzMinInterval(0);
	server.listens.clear();
	server.requests = [];
	server.hook = null;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => fakeListenbrainz(input))
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
});

let seq = 0;
/** A person with a Music list and a ListenBrainz name that exists */
function listener() {
	const n = ++seq;
	const user = db()
		.insert(schema.users)
		.values({ username: `lbperson${n}`, displayName: `LB${n}`, passwordHash: 'x' })
		.returning()
		.get();
	const list = categories.createCategoryFromTemplate(user.id, 'albums');
	const lbName = `lb${user.id}`;
	server.listens.set(lbName, []);
	return { user, list, lbName };
}

type Who = ReturnType<typeof listener>;

const connect = (who: Who, mode: 'after' | 'all' = 'all') =>
	lb.connectListenbrainz(who.user.id, { username: who.lbName, categoryId: who.list.id, mode });

async function drain(userId: number, max = 20) {
	let last: string = 'more';
	for (let i = 0; i < max && last === 'more'; i++) last = await lb.runListenbrainzPage(userId);
	return last;
}

const count = (sql: string, ...args: unknown[]) =>
	(
		rawDb()
			.prepare(sql)
			.get(...args) as { n: number }
	).n;
const plays = (userId: number) =>
	rawDb()
		.prepare('SELECT uts, track, source FROM lastfm_scrobbles WHERE user_id = ? ORDER BY uts')
		.all(userId) as { uts: number; track: string; source: string }[];
const account = (userId: number) =>
	db().select().from(schema.listenbrainzAccounts).where(eq(schema.listenbrainzAccounts.userId, userId)).get();

/** A last.fm connection holding one stored play, as if it had been imported before */
function withLastfmPlay(who: Who, p: { uts: number; artist: string; album: string; track: string }) {
	db()
		.insert(schema.lastfmAccounts)
		.values({ userId: who.user.id, username: `fm${who.user.id}`, categoryId: who.list.id })
		.run();
	lfm.applyScrobbles(who.user.id, [{ ...p, artistMbid: null, albumMbid: null, imageUrl: null }]);
}

// --- The provider -------------------------------------------------------------------------------

describe('listenbrainz provider', () => {
	it('maps a listen to a play, with the cover from the Cover Art Archive', () => {
		const release = 'e96c2e7b-94fd-4fbe-9c44-1a27d8664825';
		const art = 'f1418001-7f1e-46af-bfdb-95faeded8841';
		const p = listenToScrobble({
			listened_at: 1771414109,
			track_metadata: {
				artist_name: 'Röyksopp',
				track_name: 'Some Resolve',
				release_name: 'Profound Mysteries II',
				additional_info: { release_mbid: 'f0000000-0000-0000-0000-000000000000' },
				mbid_mapping: {
					release_mbid: release,
					caa_release_mbid: art,
					artist_mbids: ['1c70a3fc-fa3c-4be1-8b55-c3192db8a884']
				}
			}
		});
		expect(p).toEqual({
			uts: 1771414109,
			artist: 'Röyksopp',
			artistMbid: '1c70a3fc-fa3c-4be1-8b55-c3192db8a884',
			album: 'Profound Mysteries II',
			albumMbid: release,
			track: 'Some Resolve',
			imageUrl: `https://coverartarchive.org/release/${art}/front-250`
		});
	});

	it('falls back to the submitted release mbid, and has no image without a mapping', () => {
		const p = listenToScrobble({
			listened_at: 5,
			track_metadata: {
				artist_name: 'A',
				track_name: 'T',
				release_name: 'R',
				additional_info: { release_mbid: 'F1418001-7F1E-46AF-BFDB-95FAEDED8841' }
			}
		});
		expect(p?.albumMbid).toBe('f1418001-7f1e-46af-bfdb-95faeded8841');
		expect(p?.imageUrl).toBeNull();
		expect(listenToScrobble({ listened_at: 5, track_metadata: { artist_name: 'A' } })).toBeNull();
		expect(listenToScrobble({ track_metadata: { artist_name: 'A', track_name: 'T' } })).toBeNull();
	});

	it('asks for a page with max_ts, and reports how far it reached', async () => {
		server.listens.set('rob', [
			{ uts: 100, artist: 'A', album: 'X', track: 'one' },
			{ uts: 90, artist: 'A', album: 'X', track: 'two' }
		]);
		const page = await getListens('rob', { maxTs: 95 });
		expect(page.plays.map((p) => p.uts)).toEqual([90]);
		expect(page.oldest).toBe(90);
		const u = server.requests[0];
		expect(u.searchParams.get('count')).toBe('1000');
		expect(u.searchParams.get('max_ts')).toBe('95');
	});

	it('turns a 404 into notfound and a 429 into rate with the wait it asked for', async () => {
		await expect(getListens('nobody')).rejects.toMatchObject({ code: 'notfound' });
		server.hook = () => new Response('{}', { status: 429, headers: { 'X-RateLimit-Reset-In': '7' } });
		const e = await getListens('rob').catch((x) => x);
		expect(e).toBeInstanceOf(ListenbrainzError);
		expect(e).toMatchObject({ code: 'rate', retryAfterMs: 7000 });
		server.hook = () => new Response('', { status: 503 });
		await expect(getListens('rob')).rejects.toMatchObject({ code: 'unreachable' });
	});
});

// --- Connecting ---------------------------------------------------------------------------------

describe('connecting', () => {
	it('refuses a user that does not exist, with a friendly message', async () => {
		const who = listener();
		await expect(
			lb.connectListenbrainz(who.user.id, { username: 'ghost', categoryId: who.list.id, mode: 'all' })
		).rejects.toThrow("There's no ListenBrainz user called 'ghost'.");
		expect(account(who.user.id)).toBeUndefined();
	});

	it('refuses a list the person cannot add to', async () => {
		const who = listener();
		const other = listener();
		await expect(
			lb.connectListenbrainz(who.user.id, { username: who.lbName, categoryId: other.list.id, mode: 'all' })
		).rejects.toThrow("You can't add albums to that list.");
	});

	it("makes the list take albums, and 'after' starts from the newest play", async () => {
		const who = listener();
		const at = nowS() - 5000;
		withLastfmPlay(who, { uts: at, artist: 'Old', album: 'Old Album', track: 'Old Song' });
		const view = await connect(who, 'after');
		expect(view).toMatchObject({
			username: who.lbName,
			categoryId: who.list.id,
			status: 'importing',
			startFrom: at,
			found: 0,
			added: 0
		});
		expect(account(who.user.id)?.startFrom).toBe(at);
		const kinds = rawDb()
			.prepare('SELECT provider_kinds AS k FROM categories WHERE id = ?')
			.get(who.list.id) as {
			k: string;
		};
		expect(kinds.k).toContain('lastfm:album');
	});

	it("'all' starts from zero, and a person with no plays gets 0 either way", async () => {
		const who = listener();
		expect((await connect(who, 'after')).startFrom).toBe(0);
		expect((await connect(who, 'all')).startFrom).toBe(0);
	});
});

// --- Importing ----------------------------------------------------------------------------------

describe('importing', () => {
	it('works for a person with no last.fm account (and no last.fm key)', async () => {
		const who = listener();
		const t = nowS() - 3600;
		server.listens.set(who.lbName, [
			{ uts: t, artist: 'Band', album: 'Record', track: 'First' },
			{ uts: t - 300, artist: 'Band', album: 'Record', track: 'Second' },
			{ uts: t - 86_400, artist: 'Other', album: 'Disc', track: 'Solo' }
		]);
		await connect(who);
		expect(await drain(who.user.id)).toBe('done');

		const a = account(who.user.id)!;
		expect(a).toMatchObject({ found: 3, added: 3, skipped: 0, job: null, syncedUntil: t });
		expect(a.backfilledAt).not.toBeNull();
		expect(a.nextSyncAt).toBeGreaterThan(Date.now());
		expect(plays(who.user.id).map((p) => p.source)).toEqual(['listenbrainz', 'listenbrainz', 'listenbrainz']);
		// Albums became items in the list, with one log per album per day
		expect(count('SELECT COUNT(*) AS n FROM items WHERE category_id = ?', who.list.id)).toBe(2);
		expect(
			count("SELECT COUNT(*) AS n FROM item_logs WHERE user_id = ? AND source = 'lastfm'", who.user.id)
		).toBe(2);
		// Albums carry no last.fm name, so they can never refuse a different last.fm account
		expect(
			count('SELECT COUNT(*) AS n FROM lastfm_albums WHERE user_id = ? AND username IS NOT NULL', who.user.id)
		).toBe(0);
		expect(lb.getListenbrainzAccount(who.user.id)).toMatchObject({
			status: 'idle',
			added: 3,
			backfilled: true
		});
	});

	it('pages backwards with max_ts until nothing is left', async () => {
		const who = listener();
		const start = nowS() - 100_000;
		server.listens.set(
			who.lbName,
			Array.from({ length: 1500 }, (_, i) => ({
				uts: start - i * 10,
				artist: 'Band',
				album: `Record ${i % 7}`,
				track: `Song ${i}`
			}))
		);
		await connect(who);
		expect(await drain(who.user.id)).toBe('done');
		// The oldest second of a full page is read again, so found can exceed what was added by that
		expect(account(who.user.id)).toMatchObject({ added: 1500 });
		expect(account(who.user.id)!.found).toBe(1500 + account(who.user.id)!.skipped);
		expect(count('SELECT COUNT(*) AS n FROM lastfm_scrobbles WHERE user_id = ?', who.user.id)).toBe(1500);
		// 1000, then 500 (a short page is not the end by itself), then the empty one
		expect(server.requests.length).toBeLessThanOrEqual(4);
		expect(server.requests.some((u) => u.searchParams.get('max_ts'))).toBe(true);
	});

	it('leaves out plays at or before startFrom', async () => {
		const who = listener();
		const at = nowS() - 5000;
		withLastfmPlay(who, { uts: at, artist: 'Old', album: 'Old Album', track: 'Old Song' });
		server.listens.set(who.lbName, [
			{ uts: at + 3000, artist: 'New', album: 'New Album', track: 'New Song' },
			{ uts: at - 1000, artist: 'Older', album: 'Older Album', track: 'Older Song' },
			{ uts: at, artist: 'Old', album: 'Old Album', track: 'Old Song' }
		]);
		await connect(who, 'after');
		await drain(who.user.id);
		expect(plays(who.user.id).map((p) => p.track)).toEqual(['Old Song', 'New Song']);
		expect(account(who.user.id)).toMatchObject({ found: 1, added: 1 });
	});

	it('reads what is new on the hourly sync, and a rerun adds nothing', async () => {
		const who = listener();
		const t = nowS() - 7200;
		server.listens.set(who.lbName, [{ uts: t, artist: 'Band', album: 'Record', track: 'First' }]);
		await connect(who);
		await drain(who.user.id);
		expect(await lb.runListenbrainzPage(who.user.id)).toBe('idle'); // not due for an hour

		server.listens
			.get(who.lbName)!
			.unshift({ uts: t + 4000, artist: 'Band', album: 'Record', track: 'Later' });
		db().update(schema.listenbrainzAccounts).set({ nextSyncAt: 0 }).run();
		expect(await drain(who.user.id)).toBe('done');
		expect(plays(who.user.id).map((p) => p.track)).toEqual(['First', 'Later']);
		expect(account(who.user.id)).toMatchObject({ syncedUntil: t + 4000, added: 2 });
		// The sync re-read the overlap: only what was new is counted
		expect(account(who.user.id)).toMatchObject({ found: 2, skipped: 0 });

		db().update(schema.listenbrainzAccounts).set({ nextSyncAt: 0 }).run();
		await drain(who.user.id);
		expect(count('SELECT COUNT(*) AS n FROM lastfm_scrobbles WHERE user_id = ?', who.user.id)).toBe(2);
		// Re-reading everything from the start doesn't add either
		db().update(schema.listenbrainzAccounts).set({ nextSyncAt: 0, syncedUntil: 0 }).run();
		await drain(who.user.id);
		expect(count('SELECT COUNT(*) AS n FROM lastfm_scrobbles WHERE user_id = ?', who.user.id)).toBe(2);
		expect(account(who.user.id)).toMatchObject({ found: 2, added: 2, skipped: 0 });

		// A listen that reached ListenBrainz late, older than the newest one, is still stored and counted
		server.listens.get(who.lbName)!.push({ uts: t - 900, artist: 'Band', album: 'Record', track: 'Late' });
		db().update(schema.listenbrainzAccounts).set({ nextSyncAt: 0 }).run();
		await drain(who.user.id);
		expect(plays(who.user.id).map((p) => p.track)).toEqual(['Late', 'First', 'Later']);
		expect(account(who.user.id)).toMatchObject({ found: 3, added: 3, skipped: 0 });
	});
});

// --- The same listen from both services -------------------------------------------------------------

describe('duplicates across last.fm and ListenBrainz', () => {
	it('skips a listen 30 s from a last.fm play of the same track, whatever the capitalization', async () => {
		const who = listener();
		const t = nowS() - 3600;
		withLastfmPlay(who, { uts: t, artist: 'The Band', album: 'Record', track: 'Big Song' });
		server.listens.set(who.lbName, [{ uts: t + 30, artist: 'THE BAND', album: 'Record', track: 'big song' }]);
		await connect(who, 'all');
		await drain(who.user.id);
		expect(plays(who.user.id)).toEqual([{ uts: t, track: 'Big Song', source: 'lastfm' }]);
		expect(account(who.user.id)).toMatchObject({ found: 1, added: 0, skipped: 1 });
		// No album was left behind for the skipped listen
		expect(count('SELECT COUNT(*) AS n FROM lastfm_albums WHERE user_id = ?', who.user.id)).toBe(1);
	});

	it('adds a listen 10 minutes from a last.fm play, and a different track close by', async () => {
		const who = listener();
		const t = nowS() - 3600;
		withLastfmPlay(who, { uts: t, artist: 'The Band', album: 'Record', track: 'Big Song' });
		server.listens.set(who.lbName, [
			{ uts: t + 600, artist: 'The Band', album: 'Record', track: 'Big Song' },
			{ uts: t + 20, artist: 'The Band', album: 'Record', track: 'Other Song' }
		]);
		await connect(who, 'all');
		await drain(who.user.id);
		expect(plays(who.user.id).map((p) => [p.uts - t, p.source])).toEqual([
			[0, 'lastfm'],
			[20, 'listenbrainz'],
			[600, 'listenbrainz']
		]);
	});

	it('applies the other way round: last.fm skips a play ListenBrainz stored', async () => {
		const who = listener();
		const t = nowS() - 3600;
		server.listens.set(who.lbName, [{ uts: t, artist: 'The Band', album: 'Record', track: 'Big Song' }]);
		await connect(who, 'all');
		await drain(who.user.id);
		db()
			.insert(schema.lastfmAccounts)
			.values({ userId: who.user.id, username: 'fmx', categoryId: who.list.id })
			.run();
		const play = {
			artist: 'The Band',
			album: 'Record',
			track: 'Big Song',
			artistMbid: null,
			albumMbid: null,
			imageUrl: null
		};
		expect(lfm.applyScrobbles(who.user.id, [{ ...play, uts: t - 45 }])).toEqual({ inserted: 0 });
		expect(lfm.applyScrobbles(who.user.id, [{ ...play, uts: t - 900 }])).toEqual({ inserted: 1 });
		expect(plays(who.user.id).map((p) => p.source)).toEqual(['lastfm', 'listenbrainz']);
	});

	it('keeps real repeats from one service, even seconds apart', async () => {
		const who = listener();
		const t = nowS() - 3600;
		server.listens.set(who.lbName, [
			{ uts: t, artist: 'Band', album: 'Record', track: 'Short' },
			{ uts: t + 60, artist: 'Band', album: 'Record', track: 'Short' }
		]);
		await connect(who, 'all');
		await drain(who.user.id);
		expect(plays(who.user.id)).toHaveLength(2);
	});

	it('does not count the same page twice', async () => {
		const who = listener();
		const t = nowS() - 3600;
		const page = [
			{
				uts: t,
				artist: 'Band',
				album: 'Record',
				track: 'One',
				artistMbid: null,
				albumMbid: null,
				imageUrl: null
			},
			{
				uts: t - 900,
				artist: 'Band',
				album: 'Record',
				track: 'Two',
				artistMbid: null,
				albumMbid: null,
				imageUrl: null
			}
		];
		server.listens.set(who.lbName, []);
		await connect(who, 'all');
		const patch = { cursorTs: null, newest: t, finish: false };
		expect(lb.applyListens(who.user.id, page, patch)).toMatchObject({ added: 2, skipped: 0 });
		expect(lb.applyListens(who.user.id, page, patch)).toMatchObject({ added: 0, skipped: 2 });
		expect(plays(who.user.id)).toHaveLength(2);
		expect(count('SELECT COUNT(*) AS n FROM lastfm_albums WHERE user_id = ?', who.user.id)).toBe(1);
		expect(
			count("SELECT COUNT(*) AS n FROM item_logs WHERE user_id = ? AND source = 'lastfm'", who.user.id)
		).toBe(1);
	});
});

// --- Errors, settings, ending -----------------------------------------------------------------------

describe('errors and settings', () => {
	it('stops a user that vanished until reconnecting; retries an outage later', async () => {
		const who = listener();
		await connect(who);
		server.hook = () => new Response('', { status: 503 });
		expect(await lb.runListenbrainzPage(who.user.id)).toBe('idle');
		let a = account(who.user.id)!;
		expect(a).toMatchObject({ errorCode: 'unreachable', errorCount: 1 });
		expect(a.nextSyncAt).toBeGreaterThan(Date.now());
		expect(lb.getListenbrainzAccount(who.user.id)).toMatchObject({
			status: 'error',
			error: { code: 'unreachable' }
		});

		server.hook = null;
		server.listens.delete(who.lbName);
		db().update(schema.listenbrainzAccounts).set({ nextSyncAt: 0 }).run();
		expect(await lb.runListenbrainzPage(who.user.id)).toBe('idle');
		a = account(who.user.id)!;
		expect(a.errorCode).toBe('notfound');
		// Paused: not even due accounts pick it up
		db().update(schema.listenbrainzAccounts).set({ nextSyncAt: 0 }).run();
		const mine = () => server.requests.filter((u) => u.pathname.includes(who.lbName)).length;
		const before = mine();
		await lb.listenbrainzTick(1000);
		expect(mine()).toBe(before);
	});

	it('waits as long as a rate limit asked', async () => {
		const who = listener();
		await connect(who);
		server.hook = () => new Response('{}', { status: 429, headers: { 'X-RateLimit-Reset-In': '600' } });
		await lb.runListenbrainzPage(who.user.id);
		expect(account(who.user.id)!.nextSyncAt - Date.now()).toBeGreaterThan(590_000);
	});

	it('limits "sync now" to once a minute, and not while importing', async () => {
		const who = listener();
		expect(lb.requestListenbrainzSync(who.user.id).started).toBe(false); // not connected
		await connect(who);
		expect(lb.requestListenbrainzSync(who.user.id).reason).toBe('A sync is already running.');
		await drain(who.user.id);
		const now = Date.now();
		expect(lb.requestListenbrainzSync(who.user.id, now).started).toBe(true);
		expect(lb.requestListenbrainzSync(who.user.id, now + 1000).reason).toBe(
			'Please wait a minute between syncs.'
		);
		expect(lb.requestListenbrainzSync(who.user.id, now + 61_000).started).toBe(true);
	});

	it('records plays without a list, and places them once one is picked', async () => {
		const who = listener();
		const t = nowS() - 3600;
		server.listens.set(who.lbName, [{ uts: t, artist: 'Band', album: 'Record', track: 'One' }]);
		await connect(who);
		db().update(schema.listenbrainzAccounts).set({ categoryId: null }).run();
		await drain(who.user.id);
		expect(plays(who.user.id)).toHaveLength(1);
		expect(count('SELECT COUNT(*) AS n FROM items WHERE category_id = ?', who.list.id)).toBe(0);
		expect(account(who.user.id)!.errorCode).toBe('list');

		const view = lb.updateListenbrainzSettings(who.user.id, { categoryId: who.list.id });
		expect(view.error).toBeNull();
		expect(count('SELECT COUNT(*) AS n FROM items WHERE category_id = ?', who.list.id)).toBe(1);
	});

	it('disconnecting keeps the plays; deleting imported listening removes them and the account', async () => {
		const who = listener();
		const t = nowS() - 3600;
		server.listens.set(who.lbName, [{ uts: t, artist: 'Band', album: 'Record', track: 'One' }]);
		await connect(who);
		await drain(who.user.id);
		lb.disconnectListenbrainz(who.user.id);
		expect(account(who.user.id)).toBeUndefined();
		expect(plays(who.user.id)).toHaveLength(1);

		await connect(who);
		expect(lfm.hasImportedListening(who.user.id)).toBe(true);
		lfm.deleteImportedListening(who.user.id);
		expect(account(who.user.id)).toBeUndefined();
		expect(plays(who.user.id)).toHaveLength(0);
		expect(
			count("SELECT COUNT(*) AS n FROM item_logs WHERE user_id = ? AND source = 'lastfm'", who.user.id)
		).toBe(0);
	});
});

// --- The account changes while a page is on its way -------------------------------------------------

describe('replacing the account during a request', () => {
	/** Starts a page read whose request waits until `answer` is called */
	async function heldRead(who: Who) {
		let answer!: (r?: Response) => void;
		let held = false;
		vi.stubGlobal(
			'fetch',
			vi.fn((input: string | URL) => {
				if (held) return Promise.resolve(fakeListenbrainz(input));
				held = true;
				return new Promise<Response>((resolve) => {
					answer = (r) => resolve(r ?? fakeListenbrainz(input));
				});
			})
		);
		const result = lb.runListenbrainzPage(who.user.id);
		await vi.waitFor(() => expect(held).toBe(true));
		return { result, answer };
	}

	async function reconnected() {
		const who = listener();
		const t = nowS() - 3600;
		server.listens.set(who.lbName, [{ uts: t, artist: 'Wrong', album: 'Person', track: 'Not mine' }]);
		await connect(who);
		const read = await heldRead(who);
		const other = `${who.lbName}b`;
		server.listens.set(other, []);
		lb.disconnectListenbrainz(who.user.id);
		await lb.connectListenbrainz(who.user.id, { username: other, categoryId: who.list.id, mode: 'all' });
		return { who, read, other, fresh: account(who.user.id) };
	}

	it('throws the old page away', async () => {
		const { who, read, fresh } = await reconnected();
		read.answer();
		expect(await read.result).toBe('more');
		expect(plays(who.user.id)).toEqual([]);
		expect(account(who.user.id)).toEqual(fresh);
	});

	it("does not record the old request's error on the new account", async () => {
		const { who, read, fresh } = await reconnected();
		read.answer(new Response('', { status: 503 }));
		expect(await read.result).toBe('more');
		expect(account(who.user.id)).toEqual(fresh);
	});

	it('throws the page away when the account was disconnected', async () => {
		const who = listener();
		server.listens.set(who.lbName, [{ uts: nowS() - 60, artist: 'A', album: 'B', track: 'C' }]);
		await connect(who);
		const read = await heldRead(who);
		lb.disconnectListenbrainz(who.user.id);
		read.answer();
		expect(await read.result).toBe('more');
		expect(plays(who.user.id)).toEqual([]);
		expect(await lb.runListenbrainzPage(who.user.id)).toBe('idle');
	});
});

// --- The settings page's actions ----------------------------------------------------------------

describe('settings actions', () => {
	const post = (who: Who, name: 'lbConnect' | 'lbSave', fields: Record<string, string>) => {
		const body = new FormData();
		for (const [k, v] of Object.entries(fields)) body.set(k, v);
		const request = new Request('http://localhost/settings/lastfm', { method: 'POST', body });
		return actions[name]({ request, locals: { user: who.user } } as never);
	};

	it('shows the message for a list that can no longer be added to', async () => {
		const who = listener();
		const other = listener();
		const list = String(other.list.id);
		expect(await post(who, 'lbConnect', { username: who.lbName, category: list, mode: 'all' })).toMatchObject(
			{
				status: 400,
				data: { lbConnectError: "You can't add albums to that list.", lbUsername: who.lbName }
			}
		);
		await connect(who);
		expect(await post(who, 'lbSave', { category: list })).toMatchObject({
			status: 400,
			data: { lbSaveError: "You can't add albums to that list." }
		});
	});
});
