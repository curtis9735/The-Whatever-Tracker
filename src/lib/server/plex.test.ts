import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-plex-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle'), TMDB_API_KEY: 'test-key' } };
});

const { eq } = await import('drizzle-orm');
const { env } = await import('$env/dynamic/private');
const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate } = await import('./services/categories');
const { createItem, getItem, updateItem } = await import('./services/items');
const watching = await import('./services/watching');
const plexService = await import('./services/plex');
const { POST } = await import('../../routes/api/plex/webhook/[token]/+server');

const MIN = 60_000;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const EVENING = new Date(2026, 9, 16, 20, 0).getTime();

let calls: string[] = [];

beforeEach(() => {
	calls = [];
	env.TMDB_API_KEY = 'test-key';
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const url = new URL(String(input));
			const path = url.pathname.replace('/3', '');
			calls.push(path + url.search.replace(/[?&]api_key=[^&]*/, ''));
			const find = path.match(/^\/find\/(.+)$/);
			if (find) {
				const source = url.searchParams.get('external_source');
				if (find[1] === 'tt0133093') return json({ movie_results: [{ id: 603 }] });
				if (source === 'tvdb_id' && find[1] === '169')
					return json({ tv_episode_results: [{ show_id: 4000, season_number: 2 }] });
				return json({ movie_results: [], tv_results: [], tv_episode_results: [] });
			}
			if (path === '/search/tv') {
				const q = url.searchParams.get('query');
				return json({
					results:
						q === 'Fallback Show'
							? [{ id: 4010 }]
							: q === 'Parade Show'
								? [{ id: 4020 }]
								: q === 'Cleaned Show'
									? [{ id: 4030 }]
									: []
				});
			}
			if (path === '/search/movie') {
				const q = url.searchParams.get('query');
				return json({
					results: q === 'Searched Movie' ? [{ id: 8100 }] : q === 'Cleaned Movie' ? [{ id: 8200 }] : []
				});
			}
			const movie = path.match(/^\/movie\/(\d+)$/);
			if (movie) {
				return json({
					id: Number(movie[1]),
					title: `Movie ${movie[1]}`,
					runtime: 100,
					release_date: '1999-03-31'
				});
			}
			const tv = path.match(/^\/tv\/(\d+)(?:\/season\/(\d+))?$/);
			if (tv && tv[1] === '4020') {
				if (tv[2] === undefined)
					return json({
						id: 4020,
						name: 'Show 4020',
						status: 'Returning Series',
						first_air_date: '2020-01-01',
						last_episode_to_air: {
							season_number: 2026,
							episode_number: 13,
							air_date: '2026-11-29',
							runtime: 60
						},
						seasons: [
							{ season_number: 0, episode_count: 1, air_date: '2026-12-05' },
							{ season_number: 2025, episode_count: 5, air_date: '2025-01-01' },
							{ season_number: 2026, episode_count: 3, air_date: '2026-01-01' }
						]
					});
				const sn = Number(tv[2]);
				const eps: Record<number, [number, string][]> = {
					0: [[1, '2026-12-05']],
					2025: [[1, '2025-03-03']],
					2026: [
						[11, '2026-11-27'],
						[12, '2026-11-28'],
						[13, '2026-11-29']
					]
				};
				return json({
					season_number: sn,
					episodes: (eps[sn] ?? []).map(([n, d]) => ({
						episode_number: n,
						season_number: sn,
						air_date: d,
						name: 'Episode ' + n,
						runtime: 60
					}))
				});
			}
			if (tv && tv[2] === undefined) {
				return json({
					id: Number(tv[1]),
					name: `Show ${tv[1]}`,
					status: 'Ended',
					first_air_date: '2010-01-01',
					last_episode_to_air: { season_number: 2, episode_number: 3, air_date: '2011-01-01', runtime: 40 },
					seasons: [{ season_number: 2, episode_count: 3, air_date: '2011-01-01' }]
				});
			}
			if (tv) {
				return json({
					season_number: Number(tv[2]),
					episodes: [1, 2, 3].map((n) => ({
						episode_number: n,
						air_date: '2011-01-01',
						name: `Episode ${n}`,
						runtime: 40
					}))
				});
			}
			return new Response('{}', { status: 404 });
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
function person() {
	return db()
		.insert(schema.users)
		.values({ username: `p${++n}`, displayName: `Person ${n}`, passwordHash: 'x' })
		.returning()
		.get();
}

/** A person with a Movies and a TV Shows list; `movie(id)` and `show(id)` put TMDB titles on them */
function account(opts: { webhook?: boolean; plexUsername?: string } = {}) {
	const user = person();
	const movies = createCategoryFromTemplate(user.id, 'movies');
	const tv = createCategoryFromTemplate(user.id, 'tv-shows');
	if (opts.plexUsername) plexService.setPlexUsername(user.id, opts.plexUsername);
	const token = opts.webhook === false ? null : plexService.enablePlex(user.id);
	return {
		user,
		movies,
		tv,
		token: token!,
		movie: (tmdb: number) =>
			createItem(user.id, {
				categoryId: movies.id,
				title: `Movie ${tmdb}`,
				status: 'planning',
				provider: 'tmdb',
				providerKind: 'movie',
				providerId: String(tmdb)
			}),
		show: (tmdb: number) =>
			createItem(user.id, {
				categoryId: tv.id,
				title: `Show ${tmdb}`,
				status: 'planning',
				provider: 'tmdb',
				providerKind: 'tv',
				providerId: String(tmdb)
			})
	};
}

let rating = 0;
interface Opts {
	user?: string;
	offset?: number;
	duration?: number;
	/** Plex's rating key (a fresh one per test so nothing is remembered from an earlier test) */
	key?: string;
	guids?: string[];
	title?: string;
	year?: number;
	airDate?: string;
}
const movieEvent = (event: string, tmdb: number | null, o: Opts = {}) => ({
	event,
	user: true,
	owner: true,
	Account: { id: 1, title: o.user ?? 'daniel' },
	Server: { title: 'Home', uuid: 'srv-1' },
	Player: { title: 'TV', uuid: 'p-1', local: true },
	Metadata: {
		type: 'movie',
		title: o.title ?? `Movie ${tmdb}`,
		year: o.year ?? 1999,
		ratingKey: o.key ?? `m${tmdb}`,
		...(o.offset !== undefined ? { viewOffset: o.offset } : {}),
		...(o.duration !== undefined ? { duration: o.duration } : {}),
		Guid: [...(tmdb ? [`tmdb://${tmdb}`] : []), ...(o.guids ?? [])].map((id) => ({ id }))
	}
});
const episodeEvent = (event: string, season: number, episode: number, o: Opts = {}) => ({
	event,
	user: true,
	owner: true,
	Account: { id: 1, title: o.user ?? 'daniel' },
	Server: { title: 'Home', uuid: 'srv-1' },
	Player: { title: 'TV', uuid: 'p-1', local: true },
	Metadata: {
		type: 'episode',
		title: `Episode ${episode}`,
		ratingKey: `e${++rating}`,
		grandparentTitle: o.title ?? 'Some Show',
		grandparentRatingKey: o.key ?? 'show-1',
		grandparentGuid: 'plex://show/abc',
		parentIndex: season,
		index: episode,
		...(o.offset !== undefined ? { viewOffset: o.offset } : {}),
		...(o.duration !== undefined ? { duration: o.duration } : {}),
		Guid: (o.guids ?? []).map((id) => ({ id }))
	}
});

/** A Plex episode event with no season and episode number (a special, a recording) */
const unnumberedEvent = (event: string, o: Opts = {}) => {
	const e = episodeEvent(event, 1, 1, o);
	const m = e.Metadata as Record<string, unknown>;
	delete m.parentIndex;
	delete m.index;
	m.title = 'The Parade';
	m.ratingKey = 'parade-ep';
	if (o.airDate) m.originallyAvailableAt = o.airDate;
	return e;
};

/** Sends an event to a webhook address and waits until it has been handled */
async function send(token: string, payload: unknown, now = EVENING) {
	const r = plexService.receivePlex(token, payload, now);
	if (r.found) await r.done;
	return r;
}

const live = (userId: number) => watching.currentWatching(userId, EVENING).live;
const rowOf = (userId: number) =>
	rawDb().prepare('SELECT * FROM checkins WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId) as
		Record<string, unknown> | undefined;
const logsOf = (userId: number, itemId: number) =>
	rawDb().prepare('SELECT id FROM item_logs WHERE item_id = ? AND user_id = ?').all(itemId, userId);
const lastResult = (userId: number) => plexService.plexView(userId).events[0]?.result;

describe('webhook addresses and routing', () => {
	it('answers 404 for an address that is unknown, malformed or switched off', async () => {
		const a = account();
		const body = JSON.stringify(movieEvent('media.play', 603));
		const post = (token: string) =>
			POST({
				params: { token },
				request: new Request(`http://localhost/api/plex/webhook/${token}`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body
				})
			} as never);
		expect((await post(a.token)).status).toBe(200);
		expect((await post('x'.repeat(43))).status).toBe(404);
		expect((await post('short')).status).toBe(404);
		expect(plexService.receivePlex('x'.repeat(43), {}).found).toBe(false);
		plexService.disablePlex(a.user.id);
		expect((await post(a.token)).status).toBe(404);
		// A new address replaces the old one
		const first = plexService.enablePlex(a.user.id);
		const second = plexService.enablePlex(a.user.id, true);
		expect(second).not.toBe(first);
		expect(plexService.receivePlex(first, {}).found).toBe(false);
		expect(plexService.receivePlex(second, {}).found).toBe(true);
	});

	it('reads multipart form data (ignoring the poster), JSON and junk, always answering 200', async () => {
		const a = account();
		const m = a.movie(5100);
		const fd = new FormData();
		fd.set('payload', JSON.stringify(movieEvent('media.play', 5100, { duration: 100 * MIN })));
		fd.set('thumb', new Blob([new Uint8Array(2000).fill(255)], { type: 'image/jpeg' }), 'thumb.jpg');
		const post = (body: BodyInit, headers: Record<string, string> = {}) =>
			POST({
				params: { token: a.token },
				request: new Request(`http://localhost/api/plex/webhook/${a.token}`, {
					method: 'POST',
					headers,
					body
				})
			} as never);
		const res = await post(fd);
		expect(res.status).toBe(200);
		await vi.waitFor(() => expect(live(a.user.id)).toMatchObject({ itemId: m.id }));
		expect(rowOf(a.user.id)).toMatchObject({ source: 'plex' });

		expect((await post('not json at all', { 'content-type': 'text/plain' })).status).toBe(200);
		expect((await post('{"event":', { 'content-type': 'application/json' })).status).toBe(200);
		expect((await post(new FormData())).status).toBe(200);
		expect((await post('[1,2,3]', { 'content-type': 'application/json' })).status).toBe(200);
		const big = await post(new Uint8Array(6 * 1024 * 1024), { 'content-type': 'multipart/form-data' });
		expect(big.status).toBe(413);

		const raw = new Response(fd);
		const parsed = await plexService.parsePlexBody(
			raw.headers.get('content-type'),
			new Uint8Array(await raw.arrayBuffer())
		);
		expect(parsed).toMatchObject({ event: 'media.play' });
		expect(
			await plexService.parsePlexBody('multipart/form-data; boundary=x', new Uint8Array([1, 2]))
		).toBeNull();
	});

	it('sends an event to the person whose Plex username it is (any case) when they chose that address', async () => {
		const owner = account();
		const partner = account({ webhook: false, plexUsername: 'Partner' });
		plexService.setPlexVia(partner.user.id, owner.user.id);
		const m = partner.movie(5200);
		owner.movie(5200);
		await send(owner.token, movieEvent('media.play', 5200, { user: 'pARTNER' }));
		expect(live(partner.user.id)).toMatchObject({ itemId: m.id });
		expect(live(owner.user.id)).toBeNull();
		expect(plexService.plexView(partner.user.id).events[0]).toMatchObject({
			event: 'play',
			plexUser: 'pARTNER',
			result: 'Checked in'
		});
		expect(plexService.plexView(owner.user.id).events).toHaveLength(0);
	});

	it('ignores a forged Plex username for a member who did not choose the address', async () => {
		const attacker = account();
		const victim = account({ plexUsername: 'Victim' });
		const m = victim.movie(5250);
		await send(attacker.token, movieEvent('media.play', 5250, { user: 'victim' }));
		expect(live(victim.user.id)).toBeNull();
		expect(rowOf(victim.user.id)).toBeUndefined();
		expect(lastResult(attacker.user.id)).toBe('Ignored: Plex user "victim" isn\'t linked to this webhook');
		expect(plexService.plexView(victim.user.id).events).toHaveLength(0);
		// Their own address still works, and so does choosing the attacker's once they opt in
		await send(victim.token, movieEvent('media.play', 5250, { user: 'Victim' }));
		expect(live(victim.user.id)).toMatchObject({ itemId: m.id });
		watching.cancelWatching(victim.user.id, live(victim.user.id)!.id);
		plexService.setPlexVia(victim.user.id, attacker.user.id);
		await send(attacker.token, movieEvent('media.play', 5250, { user: 'victim' }));
		expect(live(victim.user.id)).toMatchObject({ itemId: m.id });
	});

	it('only lets people pick a webhook that is on, and forgets it when they go back to their own', () => {
		const a = account();
		const b = account();
		const off = account({ webhook: false });
		expect(() => plexService.setPlexVia(b.user.id, off.user.id)).toThrow(/webhook/);
		expect(() => plexService.setPlexVia(b.user.id, b.user.id)).toThrow(/webhook/);
		plexService.setPlexVia(b.user.id, a.user.id);
		expect(plexService.plexView(b.user.id).viaUserId).toBe(a.user.id);
		expect(plexService.plexView(b.user.id).viaOptions.map((o) => o.id)).toContain(a.user.id);
		plexService.setPlexVia(b.user.id, null);
		expect(plexService.plexView(b.user.id).viaUserId).toBeNull();
	});

	it('gives an unmatched Plex user to the address owner only when they have set no username', async () => {
		const owner = account();
		const m = owner.movie(5300);
		await send(owner.token, movieEvent('media.play', 5300, { user: 'someone-else' }));
		expect(live(owner.user.id)).toMatchObject({ itemId: m.id });
		watching.cancelWatching(owner.user.id, live(owner.user.id)!.id);

		plexService.setPlexUsername(owner.user.id, 'the-owner');
		await send(owner.token, movieEvent('media.play', 5300, { user: 'someone-else' }));
		expect(live(owner.user.id)).toBeNull();
		expect(lastResult(owner.user.id)).toBe('Ignored: Plex user "someone-else" isn\'t linked to this webhook');
		// The owner's own Plex account still works
		await send(owner.token, movieEvent('media.play', 5300, { user: 'The-Owner' }));
		expect(live(owner.user.id)).toMatchObject({ itemId: m.id });
	});

	it('refuses a Plex username someone else has, and keeps it while the webhook is off', () => {
		const a = account({ plexUsername: 'Taken' });
		const b = account();
		expect(() => plexService.setPlexUsername(b.user.id, 'taken')).toThrow(/can't be used/);
		plexService.disablePlex(a.user.id);
		expect(plexService.plexView(a.user.id)).toMatchObject({ enabled: false, plexUsername: 'Taken' });
		plexService.setPlexUsername(a.user.id, '');
		expect(plexService.plexView(a.user.id).plexUsername).toBeNull();
	});

	it('does not record events it never acts on', async () => {
		const a = account();
		await send(a.token, { event: 'library.new', Account: { title: 'daniel' } });
		await send(a.token, { event: 'media.rate', Account: { title: 'daniel' } });
		expect(plexService.plexView(a.user.id).events).toHaveLength(0);
		const music = movieEvent('media.play', null);
		music.Metadata.type = 'track';
		await send(a.token, music);
		// A song only shows in Recent from Plex once it counts (the scrobble)
		expect(plexService.plexView(a.user.id).events).toHaveLength(0);
	});
});

describe('a movie already in a list', () => {
	it('checks in on play, pauses, resumes and is marked watched on scrobble', async () => {
		const a = account();
		const m = a.movie(5400);
		await send(a.token, movieEvent('media.play', 5400, { offset: 30 * MIN, duration: 120 * MIN }), EVENING);
		expect(live(a.user.id)).toMatchObject({
			itemId: m.id,
			kind: 'movie',
			durationMs: 120 * MIN,
			endsAt: EVENING + 90 * MIN,
			runtimeKnown: true
		});
		expect(rowOf(a.user.id)).toMatchObject({ source: 'plex' });
		expect(getItem(a.user.id, m.id).status).toBe('watching');

		await send(a.token, movieEvent('media.pause', 5400, { offset: 40 * MIN }), EVENING + 10 * MIN);
		expect(live(a.user.id)?.pausedAt).toBe(EVENING + 10 * MIN);
		expect(lastResult(a.user.id)).toBe('Paused');

		await send(
			a.token,
			movieEvent('media.resume', 5400, { offset: 40 * MIN, duration: 120 * MIN }),
			EVENING + 20 * MIN
		);
		expect(live(a.user.id)).toMatchObject({ pausedAt: null, endsAt: EVENING + 20 * MIN + 80 * MIN });
		expect(lastResult(a.user.id)).toBe('Resumed');

		await send(a.token, movieEvent('media.scrobble', 5400), EVENING + 90 * MIN);
		expect(live(a.user.id)).toBeNull();
		expect(rowOf(a.user.id)).toMatchObject({ outcome: 'early', source: 'plex' });
		expect(getItem(a.user.id, m.id).status).toBe('completed');
		expect(logsOf(a.user.id, m.id)).toHaveLength(1);
		expect(lastResult(a.user.id)).toBe('Marked watched');

		// Plex's later stop, or a second scrobble, change nothing
		await send(a.token, movieEvent('media.stop', 5400), EVENING + 100 * MIN);
		await send(a.token, movieEvent('media.scrobble', 5400), EVENING + 101 * MIN);
		expect(logsOf(a.user.id, m.id)).toHaveLength(1);
		expect(lastResult(a.user.id)).toBe('Already marked watched');
	});

	it.each(['media.resume', 'media.play'])(
		'does not check in again on %s in the credits after the scrobble',
		async (again) => {
			const a = account();
			const m = a.movie(5405);
			const at = (event: string, offset: number) =>
				movieEvent(event, 5405, { offset: offset * MIN, duration: 100 * MIN });
			await send(a.token, at('media.play', 0), EVENING);
			await send(a.token, at('media.scrobble', 90), EVENING + 90 * MIN);
			await send(a.token, at('media.pause', 95), EVENING + 95 * MIN);
			await send(a.token, at(again, 95), EVENING + 96 * MIN);
			expect(lastResult(a.user.id)).toBe('Already marked watched');
			expect(live(a.user.id)).toBeNull();

			await watching.settleDue(EVENING + 102 * MIN);
			await send(a.token, at('media.stop', 100), EVENING + 103 * MIN);
			expect(logsOf(a.user.id, m.id)).toHaveLength(1);
			expect(getItem(a.user.id, m.id).status).toBe('completed');
		}
	);

	it('checks in again when a movie just watched is started from the beginning', async () => {
		const a = account();
		const m = a.movie(5406);
		await send(a.token, movieEvent('media.scrobble', 5406), EVENING);
		await send(
			a.token,
			movieEvent('media.play', 5406, { offset: 0, duration: 100 * MIN }),
			EVENING + 30 * MIN
		);
		expect(lastResult(a.user.id)).toBe('Checked in');
		expect(live(a.user.id)).toMatchObject({ itemId: m.id });
	});

	it('marks it watched on a scrobble even when the play event was missed', async () => {
		const a = account();
		const m = a.movie(5410);
		await send(a.token, movieEvent('media.scrobble', 5410), EVENING);
		expect(getItem(a.user.id, m.id).status).toBe('completed');
		expect(logsOf(a.user.id, m.id)).toHaveLength(1);
		expect(live(a.user.id)).toBeNull();
	});

	it('cancels the check-in on stop, putting the status back', async () => {
		const a = account();
		const m = a.movie(5420);
		await send(a.token, movieEvent('media.play', 5420), EVENING);
		await send(a.token, movieEvent('media.stop', 5420, { offset: 5 * MIN }), EVENING + 5 * MIN);
		expect(live(a.user.id)).toBeNull();
		expect(rowOf(a.user.id)).toMatchObject({ outcome: 'cancelled' });
		expect(getItem(a.user.id, m.id).status).toBe('planning');
		expect(logsOf(a.user.id, m.id)).toHaveLength(0);

		// Playing again later starts a new check-in at the right remaining time
		await send(
			a.token,
			movieEvent('media.play', 5420, { offset: 60 * MIN, duration: 100 * MIN }),
			EVENING + 60 * MIN
		);
		expect(live(a.user.id)).toMatchObject({ endsAt: EVENING + 100 * MIN });
	});

	it('leaves a check-in made by hand alone on pause and stop, but resumes it on play', async () => {
		const a = account();
		const m = a.movie(5430);
		await watching.startWatching(a.user.id, m.id, null, {}, EVENING);
		await send(a.token, movieEvent('media.pause', 5430), EVENING + MIN);
		await send(a.token, movieEvent('media.stop', 5430), EVENING + 2 * MIN);
		expect(live(a.user.id)).toMatchObject({ itemId: m.id, pausedAt: null });
		expect(lastResult(a.user.id)).toBe('Ignored: no check-in from Plex for this');
		await send(a.token, movieEvent('media.play', 5430), EVENING + 3 * MIN);
		expect(lastResult(a.user.id)).toBe('Already checked in');
		expect(rowOf(a.user.id)).toMatchObject({ source: null });
	});

	it('cancels a running Plex check-in when Plex plays something else, and finishes one made by hand', async () => {
		const a = account();
		const first = a.movie(5440);
		const second = a.movie(5441);
		const third = a.movie(5442);
		await send(a.token, movieEvent('media.play', 5440), EVENING);
		await send(a.token, movieEvent('media.play', 5441), EVENING + MIN);
		expect(live(a.user.id)).toMatchObject({ itemId: second.id });
		const rows = rawDb()
			.prepare('SELECT item_id, outcome FROM checkins WHERE user_id = ? ORDER BY id')
			.all(a.user.id);
		expect(rows).toEqual([
			{ item_id: first.id, outcome: 'cancelled' },
			{ item_id: second.id, outcome: null }
		]);
		expect(logsOf(a.user.id, first.id)).toHaveLength(0);
		expect(getItem(a.user.id, first.id).status).toBe('planning');

		watching.cancelWatching(a.user.id, live(a.user.id)!.id, EVENING + 2 * MIN);
		await watching.startWatching(a.user.id, second.id, null, {}, EVENING + 3 * MIN);
		await send(a.token, movieEvent('media.play', 5442), EVENING + 4 * MIN);
		expect(live(a.user.id)).toMatchObject({ itemId: third.id });
		expect(getItem(a.user.id, second.id).status).toBe('completed');
		expect(logsOf(a.user.id, second.id)).toHaveLength(1);
	});

	it('handles a play and a pause that arrive together in order', async () => {
		const a = account();
		a.movie(5450);
		const p1 = plexService.receivePlex(a.token, movieEvent('media.play', 5450), EVENING);
		const p2 = plexService.receivePlex(a.token, movieEvent('media.pause', 5450), EVENING + 1000);
		await Promise.all([p1, p2].map((r) => (r.found ? r.done : null)));
		expect(live(a.user.id)?.pausedAt).toBe(EVENING + 1000);
	});

	it('finds the movie by IMDb id or by name when Plex has no TMDB id, remembering the answer', async () => {
		const a = account();
		const byImdb = a.movie(603);
		await send(
			a.token,
			movieEvent('media.play', null, { guids: ['imdb://tt0133093'], key: 'imdb-key' }),
			EVENING
		);
		expect(live(a.user.id)).toMatchObject({ itemId: byImdb.id });
		const before = calls.filter((c) => c.startsWith('/find')).length;
		await send(
			a.token,
			movieEvent('media.pause', null, { guids: ['imdb://tt0133093'], key: 'imdb-key' }),
			EVENING + MIN
		);
		await send(
			a.token,
			movieEvent('media.resume', null, { guids: ['imdb://tt0133093'], key: 'imdb-key' }),
			EVENING + 2 * MIN
		);
		expect(calls.filter((c) => c.startsWith('/find')).length).toBe(before);
		expect(live(a.user.id)).toMatchObject({ itemId: byImdb.id, pausedAt: null });
		watching.cancelWatching(a.user.id, live(a.user.id)!.id);

		const byName = a.movie(8100);
		await send(
			a.token,
			movieEvent('media.play', null, { title: 'Searched Movie', key: 'name-key' }),
			EVENING + 3 * MIN
		);
		expect(live(a.user.id)).toMatchObject({ itemId: byName.id });
		await send(
			a.token,
			movieEvent('media.play', null, { title: 'Nobody Knows', key: 'unknown-key' }),
			EVENING + 4 * MIN
		);
		expect(lastResult(a.user.id)).toBe('Added to Movies (not found on TMDB) and checked in');
	});
});

describe('episodes', () => {
	it('checks in to the episode Plex plays, finding the show from the episode id', async () => {
		const a = account();
		const show = a.show(4000);
		await send(
			a.token,
			episodeEvent('media.play', 2, 2, {
				guids: ['tvdb://169'],
				key: 'show-A',
				duration: 30 * MIN,
				offset: 10 * MIN
			}),
			EVENING
		);
		expect(live(a.user.id)).toMatchObject({
			itemId: show.id,
			kind: 'episode',
			season: 2,
			episode: 2,
			episodeTitle: 'Episode 2',
			durationMs: 30 * MIN,
			endsAt: EVENING + 20 * MIN
		});
		expect(rowOf(a.user.id)).toMatchObject({ source: 'plex' });

		await send(
			a.token,
			episodeEvent('media.scrobble', 2, 2, { guids: ['tvdb://169'], key: 'show-A' }),
			EVENING + 25 * MIN
		);
		const plays = rawDb()
			.prepare('SELECT season, episode FROM episode_watches WHERE item_id = ? AND user_id = ?')
			.all(show.id, a.user.id);
		expect(plays).toEqual([{ season: 2, episode: 2 }]);

		// The next episode starts a new check-in
		await send(
			a.token,
			episodeEvent('media.play', 2, 3, { guids: ['tvdb://170'], key: 'show-A' }),
			EVENING + 30 * MIN
		);
		expect(live(a.user.id)).toMatchObject({ season: 2, episode: 3 });
	});

	it('does not count an episode twice when it is resumed in the credits after the scrobble', async () => {
		const a = account();
		const show = a.show(4010);
		const at = (event: string, offset: number) =>
			episodeEvent(event, 2, 1, {
				title: 'Fallback Show',
				key: 'show-B',
				offset: offset * MIN,
				duration: 40 * MIN
			});
		await send(a.token, at('media.play', 0), EVENING);
		await send(a.token, at('media.scrobble', 36), EVENING + 36 * MIN);
		await send(a.token, at('media.pause', 38), EVENING + 38 * MIN);
		await send(a.token, at('media.resume', 38), EVENING + 39 * MIN);
		expect(lastResult(a.user.id)).toBe('Already marked watched');
		expect(live(a.user.id)).toBeNull();

		await watching.settleDue(EVENING + 45 * MIN);
		await send(a.token, at('media.stop', 40), EVENING + 46 * MIN);
		const plays = rawDb()
			.prepare('SELECT season, episode FROM episode_watches WHERE item_id = ? AND user_id = ?')
			.all(show.id, a.user.id);
		expect(plays).toEqual([{ season: 2, episode: 1 }]);

		// Watching it again from the start is a new check-in
		await send(a.token, at('media.play', 0), EVENING + 50 * MIN);
		expect(live(a.user.id)).toMatchObject({ itemId: show.id, season: 2, episode: 1 });
	});

	it('falls back to searching TMDB by the show name', async () => {
		const a = account();
		const show = a.show(4010);
		await send(a.token, episodeEvent('media.play', 2, 1, { title: 'Fallback Show', key: 'show-B' }), EVENING);
		expect(live(a.user.id)).toMatchObject({ itemId: show.id, season: 2, episode: 1 });
	});

	it('does not resume a different episode of the same show', async () => {
		const a = account();
		const ev = (e: string, ep: number) =>
			episodeEvent(e, 2, ep, { title: 'Fallback Show', key: 'show-C', guids: [] });
		// 'Fallback Show' resolves to TMDB 4010
		a.show(4010);
		await send(a.token, ev('media.play', 1), EVENING);
		await send(a.token, ev('media.pause', 1), EVENING + MIN);
		await send(a.token, ev('media.play', 2), EVENING + 2 * MIN);
		expect(live(a.user.id)).toMatchObject({ season: 2, episode: 2, pausedAt: null });
		expect(rowOf(a.user.id)).toMatchObject({ outcome: null, episode: 2 });
	});
});

describe('episodes Plex sends without a season and episode number', () => {
	const parade = (o: Opts = {}) => ({ title: 'Parade Show', key: 'parade-show', ...o });
	const count = (id: number) =>
		(rawDb().prepare('SELECT COUNT(*) AS n FROM checkins WHERE user_id = ?').get(id) as { n: number }).n;

	it('finds the episode that aired on the date Plex gives, and finishes it like a numbered one', async () => {
		const a = account();
		const show = a.show(4020);
		await send(a.token, unnumberedEvent('media.play', parade({ airDate: '2026-11-28' })), EVENING);
		expect(live(a.user.id)).toMatchObject({ itemId: show.id, season: 2026, episode: 12 });
		expect(lastResult(a.user.id)).toBe('Checked in: S2026 E12 (matched by air date)');
		await send(
			a.token,
			unnumberedEvent('media.scrobble', parade({ airDate: '2026-11-28' })),
			EVENING + 50 * MIN
		);
		const plays = rawDb()
			.prepare('SELECT season, episode FROM episode_watches WHERE item_id = ? AND user_id = ?')
			.all(show.id, a.user.id);
		expect(plays).toEqual([{ season: 2026, episode: 12 }]);
		expect(lastResult(a.user.id)).toBe('Marked watched: S2026 E12 (matched by air date)');
	});

	it('finds a special in season 0 by its air date', async () => {
		const a = account();
		a.show(4020);
		await send(a.token, unnumberedEvent('media.play', parade({ airDate: '2026-12-05' })), EVENING);
		expect(live(a.user.id)).toMatchObject({ season: 0, episode: 1 });
	});

	it('checks in to the show itself when no episode aired on that date', async () => {
		const a = account();
		const show = a.show(4020);
		await send(a.token, unnumberedEvent('media.play', parade({ airDate: '2026-06-06' })), EVENING);
		expect(live(a.user.id)).toMatchObject({ itemId: show.id, season: null, episode: null });
		expect(lastResult(a.user.id)).toBe('Checked in to the show (Plex sent no episode number)');
	});

	it('checks in to the show itself when Plex sends no air date', async () => {
		const a = account();
		const show = a.show(4020);
		await send(a.token, unnumberedEvent('media.play', parade()), EVENING);
		expect(live(a.user.id)).toMatchObject({ itemId: show.id, season: null, episode: null });
		expect(lastResult(a.user.id)).toBe('Checked in to the show (Plex sent no episode number)');
	});

	it('does not duplicate the check-in on pause and resume, and stop cancels it', async () => {
		const a = account();
		const show = a.show(4020);
		await send(a.token, unnumberedEvent('media.play', parade()), EVENING);
		await send(a.token, unnumberedEvent('media.pause', parade()), EVENING + MIN);
		expect(live(a.user.id)?.pausedAt).toBe(EVENING + MIN);
		await send(a.token, unnumberedEvent('media.resume', parade()), EVENING + 2 * MIN);
		expect(live(a.user.id)).toMatchObject({ pausedAt: null });
		expect(lastResult(a.user.id)).toBe('Resumed (Plex sent no episode number)');
		expect(count(a.user.id)).toBe(1);
		await send(a.token, unnumberedEvent('media.stop', parade()), EVENING + 3 * MIN);
		expect(live(a.user.id)).toBeNull();
		expect(rowOf(a.user.id)).toMatchObject({ outcome: 'cancelled' });
		expect(logsOf(a.user.id, show.id)).toHaveLength(0);
	});

	it.each(['watching', 'completed', 'dropped', 'planning'])(
		'only completes a show not started yet: from %s, and undo keeps it',
		async (status) => {
			const a = account();
			const show = a.show(4020);
			updateItem(a.user.id, show.id, { status });
			await send(a.token, unnumberedEvent('media.play', parade()), EVENING);
			await send(a.token, unnumberedEvent('media.scrobble', parade()), EVENING + 50 * MIN);
			expect(logsOf(a.user.id, show.id)).toHaveLength(1);
			expect(getItem(a.user.id, show.id).status).toBe(status === 'planning' ? 'completed' : status);
			await watching.undoFinished(a.user.id, rowOf(a.user.id)!.id as number);
			expect(getItem(a.user.id, show.id).status).toBe(status);
		}
	);

	it('finishes it into exactly one log on scrobble, and ignores a repeat', async () => {
		const a = account();
		const show = a.show(4020);
		await send(a.token, unnumberedEvent('media.play', parade()), EVENING);
		await send(a.token, unnumberedEvent('media.pause', parade()), EVENING + MIN);
		await send(a.token, unnumberedEvent('media.resume', parade()), EVENING + 2 * MIN);
		await send(a.token, unnumberedEvent('media.scrobble', parade()), EVENING + 50 * MIN);
		expect(live(a.user.id)).toBeNull();
		expect(logsOf(a.user.id, show.id)).toHaveLength(1);
		expect(count(a.user.id)).toBe(1);
		expect(lastResult(a.user.id)).toBe('Marked watched (Plex sent no episode number)');
		await send(a.token, unnumberedEvent('media.scrobble', parade()), EVENING + 51 * MIN);
		expect(logsOf(a.user.id, show.id)).toHaveLength(1);
		expect(lastResult(a.user.id)).toBe('Already marked watched (Plex sent no episode number)');
	});
});

describe('titles that are not in a list yet', () => {
	it('adds a movie to the list with the most movies, then checks in', async () => {
		const a = account();
		createCategoryFromTemplate(a.user.id, 'movies'); // a second, empty one
		a.movie(5500);
		a.movie(5501);
		await send(a.token, movieEvent('media.play', 5700), EVENING);
		const item = rawDb()
			.prepare(
				"SELECT id, category_id AS categoryId, title FROM items WHERE user_id = ? AND provider_id = '5700'"
			)
			.get(a.user.id) as { id: number; categoryId: number; title: string };
		expect(item).toMatchObject({ categoryId: a.movies.id, title: 'Movie 5700' });
		expect(live(a.user.id)).toMatchObject({ itemId: item.id, title: 'Movie 5700' });
		expect(lastResult(a.user.id)).toBe('Added to Movies and checked in');
	});

	it('adds a show and makes a TV list from the template when there is none', async () => {
		const user = person();
		const token = plexService.enablePlex(user.id);
		await send(token, episodeEvent('media.play', 2, 1, { title: 'Fallback Show', key: 'show-D' }), EVENING);
		const list = rawDb().prepare('SELECT id, name FROM categories WHERE user_id = ?').get(user.id) as {
			id: number;
			name: string;
		};
		expect(list.name).toBe('TV Shows');
		expect(live(user.id)).toMatchObject({ title: 'Show 4010', season: 2, episode: 1 });
		expect(plexService.plexView(user.id).events[0].result).toBe('Added to TV Shows and checked in');
	});

	it('marks a title watched on scrobble even when it was never in a list', async () => {
		const a = account();
		await send(a.token, movieEvent('media.scrobble', 5800), EVENING);
		const item = rawDb()
			.prepare("SELECT id FROM items WHERE user_id = ? AND provider_id = '5800'")
			.get(a.user.id) as { id: number };
		expect(getItem(a.user.id, item.id).status).toBe('completed');
		expect(logsOf(a.user.id, item.id)).toHaveLength(1);
	});

	it('records that TMDB is not set up instead of failing', async () => {
		const a = account();
		a.movie(5900);
		env.TMDB_API_KEY = '';
		await send(a.token, movieEvent('media.play', 5900, { key: 'no-tmdb-key' }), EVENING);
		expect(lastResult(a.user.id)).toBe("Ignored: TMDB isn't set up");
		expect(live(a.user.id)).toBeNull();
	});
});

describe('recent events', () => {
	it('keeps the last ten, newest first', async () => {
		const a = account();
		a.movie(6000);
		for (let i = 0; i < 12; i++) {
			await send(a.token, movieEvent(i % 2 ? 'media.pause' : 'media.play', 6000), EVENING + i * 1000);
		}
		const events = plexService.plexView(a.user.id).events;
		expect(events).toHaveLength(10);
		expect(events[0].at).toBe(EVENING + 11 * 1000);
		expect(events[9].at).toBe(EVENING + 2 * 1000);
	});
});

describe('cleaning a guide edition title', () => {
	const clean = plexService.cleanPlexTitle;

	it('strips leading editions and years', () => {
		expect(clean("100th Macy's Thanksgiving Day Parade")).toBe("Macy's Thanksgiving Day Parade");
		expect(clean('The 98th Annual Academy Awards')).toBe('Academy Awards');
		expect(clean('98th Annual Academy Awards')).toBe('Academy Awards');
		expect(clean('The 2026 Rose Parade')).toBe('Rose Parade');
		expect(clean('2026 Rose Parade')).toBe('Rose Parade');
		expect(clean('The 1st Annual Live Show')).toBe('Show');
		expect(clean('22nd Tony Awards')).toBe('Tony Awards');
	});

	it('strips a trailing year', () => {
		expect(clean('Rose Parade 2026')).toBe('Rose Parade');
		expect(clean('Rose Parade (2026)')).toBe('Rose Parade');
		expect(clean('Rose Parade - 2026')).toBe('Rose Parade');
		expect(clean('The 98th Annual Academy Awards 2026')).toBe('Academy Awards');
	});

	it('leaves ordinary titles alone and never strips a title to nothing', () => {
		for (const t of [
			'9-1-1',
			'1923',
			'24',
			'The 100',
			'The Office',
			'2026',
			'(2026)',
			'100th',
			'Some Show',
			'1999'
		])
			expect(clean(t)).toBe(t);
		expect(clean('  Spaced   Out  ')).toBe('Spaced Out');
		expect(clean('Show 1850')).toBe('Show 1850');
	});
});

describe('titles TMDB only knows by a cleaner name', () => {
	it('retries a show with the cleaned title and checks in to it', async () => {
		const a = account();
		const show = a.show(4030);
		await send(
			a.token,
			episodeEvent('media.play', 1, 1, { title: '100th Cleaned Show', key: 'cleaned-show' }),
			EVENING
		);
		expect(calls).toContain('/search/tv?query=100th+Cleaned+Show&include_adult=false&page=1');
		expect(calls).toContain('/search/tv?query=Cleaned+Show&include_adult=false&page=1');
		expect(live(a.user.id)).toMatchObject({ itemId: show.id, season: 1, episode: 1 });
		expect(lastResult(a.user.id)).toBe('Checked in');
	});

	it('retries a movie with the cleaned title', async () => {
		const a = account();
		const m = a.movie(8200);
		await send(
			a.token,
			movieEvent('media.play', null, { title: 'Cleaned Movie (2026)', key: 'cleaned-movie' }),
			EVENING
		);
		expect(live(a.user.id)).toMatchObject({ itemId: m.id });
	});

	it('does not search again when the title is already clean', async () => {
		const a = account();
		await send(a.token, movieEvent('media.play', null, { title: 'Nobody Home', key: 'clean-miss' }), EVENING);
		expect(calls.filter((c) => c.startsWith('/search/movie'))).toHaveLength(1);
	});
});

describe('titles TMDB does not have', () => {
	const unknown = (event: string, o: Opts = {}) =>
		unnumberedEvent(event, { title: '5th Unknown Parade', key: 'unk-parade', ...o });
	const count = (id: number) =>
		(rawDb().prepare('SELECT COUNT(*) AS n FROM checkins WHERE user_id = ?').get(id) as { n: number }).n;
	const itemsNamed = (id: number, title: string) =>
		rawDb()
			.prepare('SELECT id, provider, category_id AS categoryId FROM items WHERE user_id = ? AND title = ?')
			.all(id, title) as { id: number; provider: string | null; categoryId: number }[];

	it('adds one plain show and one check-in across play, pause, resume and stop', async () => {
		const a = account();
		await send(a.token, unknown('media.play'), EVENING);
		const items = itemsNamed(a.user.id, 'Unknown Parade');
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ provider: null, categoryId: a.tv.id });
		expect(live(a.user.id)).toMatchObject({ itemId: items[0].id, season: null, episode: null });
		expect(lastResult(a.user.id)).toBe('Added to TV Shows (not found on TMDB) and checked in to the show');

		await send(a.token, unknown('media.pause'), EVENING + MIN);
		expect(live(a.user.id)?.pausedAt).toBe(EVENING + MIN);
		expect(lastResult(a.user.id)).toBe('Paused (not found on TMDB)');
		await send(a.token, unknown('media.resume'), EVENING + 2 * MIN);
		expect(live(a.user.id)).toMatchObject({ pausedAt: null });
		expect(lastResult(a.user.id)).toBe('Resumed (not found on TMDB)');
		await send(a.token, unknown('media.play'), EVENING + 2 * MIN);
		expect(lastResult(a.user.id)).toBe('Already checked in (not found on TMDB)');
		expect(count(a.user.id)).toBe(1);
		await send(a.token, unknown('media.stop'), EVENING + 3 * MIN);
		expect(live(a.user.id)).toBeNull();
		expect(rowOf(a.user.id)).toMatchObject({ outcome: 'cancelled' });
		expect(itemsNamed(a.user.id, 'Unknown Parade')).toHaveLength(1);
		expect(logsOf(a.user.id, items[0].id)).toHaveLength(0);

		// Playing it again checks in to the same item
		await send(a.token, unknown('media.play'), EVENING + 4 * MIN);
		expect(lastResult(a.user.id)).toBe('Checked in to the show (not found on TMDB)');
		expect(itemsNamed(a.user.id, 'Unknown Parade')).toHaveLength(1);
		await send(a.token, unknown('media.scrobble'), EVENING + 20 * MIN);
		expect(logsOf(a.user.id, items[0].id)).toHaveLength(1);
		expect(getItem(a.user.id, items[0].id).status).toBe('completed');
		expect(lastResult(a.user.id)).toBe('Marked watched (not found on TMDB)');
	});

	it('leaves a show kept by name in the status it had', async () => {
		const a = account();
		const mine = createItem(a.user.id, { categoryId: a.tv.id, title: 'Unknown Parade', status: 'watching' });
		await send(a.token, unknown('media.scrobble', { key: 'unk-going' }), EVENING);
		expect(logsOf(a.user.id, mine.id)).toHaveLength(1);
		expect(getItem(a.user.id, mine.id).status).toBe('watching');
	});

	it('reuses an item of the same name in their TV list, whatever the case or punctuation', async () => {
		const a = account();
		const mine = createItem(a.user.id, { categoryId: a.tv.id, title: 'unknown parade!', status: 'planning' });
		await send(a.token, unknown('media.play', { key: 'unk-reuse' }), EVENING);
		expect(live(a.user.id)).toMatchObject({ itemId: mine.id });
		expect(lastResult(a.user.id)).toBe('Checked in to the show (not found on TMDB)');
		const raw = createItem(a.user.id, { categoryId: a.tv.id, title: '5th Other Parade', status: 'planning' });
		watching.cancelWatching(a.user.id, live(a.user.id)!.id);
		await send(a.token, unknown('media.play', { title: '5th Other Parade', key: 'unk-raw' }), EVENING + MIN);
		expect(live(a.user.id)).toMatchObject({ itemId: raw.id });
		expect(itemsNamed(a.user.id, 'Other Parade')).toHaveLength(0);
	});

	it('checks in to the show even when Plex sent a season and episode, and says so', async () => {
		const a = account();
		await send(
			a.token,
			episodeEvent('media.play', 2, 3, { title: 'Obscure Show', key: 'obscure-1' }),
			EVENING
		);
		expect(live(a.user.id)).toMatchObject({ season: null, episode: null });
		expect(lastResult(a.user.id)).toBe(
			"Added to TV Shows (not found on TMDB) and checked in to the show (Plex sent S2 E3, which isn't tracked without TMDB)"
		);
		await send(
			a.token,
			episodeEvent('media.pause', 2, 3, { title: 'Obscure Show', key: 'obscure-1' }),
			EVENING + MIN
		);
		expect(count(a.user.id)).toBe(1);
		expect(itemsNamed(a.user.id, 'Obscure Show')).toHaveLength(1);
	});

	it('adds an unknown movie to their Movies list, or reuses one of the same name', async () => {
		const a = account();
		const ev = (event: string, key = 'unk-movie-1') => movieEvent(event, null, { title: 'Home Video', key });
		await send(a.token, ev('media.play'), EVENING);
		const items = itemsNamed(a.user.id, 'Home Video');
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ provider: null, categoryId: a.movies.id });
		expect(live(a.user.id)).toMatchObject({ itemId: items[0].id });
		expect(lastResult(a.user.id)).toBe('Added to Movies (not found on TMDB) and checked in');
		await send(a.token, ev('media.pause'), EVENING + MIN);
		await send(a.token, ev('media.resume'), EVENING + 2 * MIN);
		expect(count(a.user.id)).toBe(1);
		await send(a.token, ev('media.scrobble'), EVENING + 30 * MIN);
		expect(logsOf(a.user.id, items[0].id)).toHaveLength(1);

		const mine = createItem(a.user.id, {
			categoryId: a.movies.id,
			title: 'Birthday Tape',
			status: 'planning'
		});
		await send(
			a.token,
			movieEvent('media.play', null, { title: 'birthday tape', key: 'unk-movie-2' }),
			EVENING + 40 * MIN
		);
		expect(live(a.user.id)).toMatchObject({ itemId: mine.id });
		expect(lastResult(a.user.id)).toBe('Checked in (not found on TMDB)');
	});
});

describe('songs played on Plex', () => {
	const UTS = Math.floor(EVENING / 1000);
	const trackEvent = (event: string, o: { title?: string; lastViewedAt?: number; artist?: string } = {}) => ({
		event,
		user: true,
		owner: true,
		Account: { id: 1, title: 'daniel' },
		Server: { title: 'Home', uuid: 'srv-1' },
		Player: { title: 'Plexamp', uuid: 'p-2', local: true },
		Metadata: {
			type: 'track',
			title: o.title ?? 'Teardrop',
			grandparentTitle: 'Massive Attack',
			parentTitle: 'Mezzanine',
			thumb: '/library/metadata/1/thumb/2',
			...(o.artist ? { originalTitle: o.artist } : {}),
			...(o.lastViewedAt ? { lastViewedAt: o.lastViewedAt } : {})
		}
	});
	const musicPlays = (userId: number) =>
		rawDb()
			.prepare(
				'SELECT uts, track, source, track_key AS trackKey FROM lastfm_scrobbles WHERE user_id = ? ORDER BY uts'
			)
			.all(userId) as { uts: number; track: string; source: string; trackKey: string }[];
	const lbPlay = (uts: number, artist = 'Massive Attack', track = 'Teardrop') => ({
		uts,
		artist,
		artistMbid: null,
		album: 'Mezzanine',
		albumMbid: null,
		track,
		imageUrl: null
	});

	it('stores a scrobble as a play from Plex, with its album and day log in a new Music list', async () => {
		const a = account();
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		expect(musicPlays(a.user.id)).toMatchObject([{ uts: UTS, track: 'Teardrop', source: 'plex' }]);
		const album = rawDb()
			.prepare('SELECT item_id AS itemId, image_url AS img, username FROM lastfm_albums WHERE user_id = ?')
			.get(a.user.id) as { itemId: number; img: string | null; username: string | null };
		expect(album.img).toBeNull();
		expect(album.username).toBeNull();
		const item = rawDb()
			.prepare('SELECT title, category_id AS cat FROM items WHERE id = ?')
			.get(album.itemId) as { title: string; cat: number };
		expect(item.title).toBe('Mezzanine');
		expect(logsOf(a.user.id, album.itemId)).toHaveLength(1);
		const list = rawDb().prepare('SELECT name FROM categories WHERE id = ?').get(item.cat) as {
			name: string;
		};
		expect(list.name).toBe('Music');
		expect(lastResult(a.user.id)).toBe('Added to Music');
	});

	it('adds one play when the same event arrives twice', async () => {
		const a = account();
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		expect(musicPlays(a.user.id)).toHaveLength(1);
		expect(lastResult(a.user.id)).toBe('Already counted');
	});

	it('uses the time of the event when Plex gives no lastViewedAt, and ignores plays and pauses', async () => {
		const a = account();
		await send(a.token, trackEvent('media.play'));
		await send(a.token, trackEvent('media.pause'));
		await send(a.token, trackEvent('media.stop'));
		expect(musicPlays(a.user.id)).toHaveLength(0);
		expect(plexService.plexView(a.user.id).events).toHaveLength(0);
		await send(a.token, trackEvent('media.scrobble'));
		expect(musicPlays(a.user.id).map((p) => p.uts)).toEqual([UTS]);
		expect(plexService.plexView(a.user.id).events.map((e) => e.event)).toEqual(['scrobble']);
	});

	it('hides song play, pause and stop events recorded before they were left out', async () => {
		const a = account();
		const ins = rawDb().prepare(
			'INSERT INTO plex_events (user_id, at, event, plex_user, title, result) VALUES (?, ?, ?, ?, ?, ?)'
		);
		ins.run(a.user.id, 1, 'play', 'daniel', 'Band · Song', 'Ignored: not a movie or episode');
		ins.run(a.user.id, 2, 'stop', 'daniel', 'Band · Song', 'Ignored: not a movie or episode');
		ins.run(a.user.id, 3, 'scrobble', 'daniel', 'Band · Song', 'Added to Music');
		expect(plexService.plexView(a.user.id).events.map((e) => e.event)).toEqual(['scrobble']);
	});

	it('is the same listen as a ListenBrainz play 40 s away, whichever arrives first', async () => {
		const { storePlays } = await import('./services/lastfm/plays');
		const run = (fn: () => unknown) => rawDb().transaction(fn)();
		// Plex first, then ListenBrainz
		const a = account();
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		const ctx = { categoryId: a.movies.id, ownerId: a.user.id, name: 'x', statuses: [] };
		run(() => storePlays(a.user.id, [lbPlay(UTS + 40)], { source: 'listenbrainz', username: null, ctx }));
		expect(musicPlays(a.user.id).map((p) => p.source)).toEqual(['plex']);
		// ListenBrainz first, then Plex
		const b = account();
		const list = createCategoryFromTemplate(b.user.id, 'albums');
		run(() =>
			storePlays(b.user.id, [lbPlay(UTS - 40)], {
				source: 'listenbrainz',
				username: null,
				ctx: { categoryId: list.id, ownerId: b.user.id, name: list.name, statuses: list.statuses }
			})
		);
		await send(b.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		expect(musicPlays(b.user.id).map((p) => p.source)).toEqual(['listenbrainz']);
		expect(lastResult(b.user.id)).toBe('Already counted');
	});

	it("matches other services by the song's own artist on a compilation, else the album artist", async () => {
		const a = account();
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS, artist: 'Tricky' }));
		expect(musicPlays(a.user.id)[0].trackKey).toBe('tricky|teardrop');
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS + 600, title: 'Angel' }));
		expect(musicPlays(a.user.id)[1].trackKey).toBe('massive attack|angel');
	});

	it('ignores songs when the person turned music plays off, and starts again when on', async () => {
		const a = account();
		expect(plexService.plexView(a.user.id).musicPlays).toBe(true);
		plexService.setMusicPlays(a.user.id, false);
		expect(plexService.plexView(a.user.id).musicPlays).toBe(false);
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		expect(musicPlays(a.user.id)).toHaveLength(0);
		expect(lastResult(a.user.id)).toBe('Ignored: music plays are turned off');
		// The Plex username and webhook are kept
		expect(plexService.plexView(a.user.id).enabled).toBe(true);
		plexService.setMusicPlays(a.user.id, true);
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		expect(musicPlays(a.user.id)).toHaveLength(1);
	});

	it("puts albums in the list of the person's ListenBrainz account, else their last.fm one", async () => {
		const a = account();
		const lb = createCategoryFromTemplate(a.user.id, 'albums');
		db()
			.insert(schema.listenbrainzAccounts)
			.values({ userId: a.user.id, username: 'lbx', categoryId: lb.id })
			.run();
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		const cat = (u: number) =>
			rawDb()
				.prepare(
					'SELECT i.category_id AS cat FROM lastfm_albums l JOIN items i ON i.id = l.item_id WHERE l.user_id = ?'
				)
				.all(u) as { cat: number }[];
		expect(cat(a.user.id)).toEqual([{ cat: lb.id }]);
		// Without ListenBrainz: last.fm's list
		const b = account();
		const fm = createCategoryFromTemplate(b.user.id, 'albums');
		db()
			.insert(schema.lastfmAccounts)
			.values({ userId: b.user.id, username: 'fmx', categoryId: fm.id })
			.run();
		await send(b.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		expect(cat(b.user.id)).toEqual([{ cat: fm.id }]);
	});

	it('uses a MusicBrainz album list, but prefers a last.fm one', async () => {
		const list = (userId: number, kind: string) => {
			const c = createCategoryFromTemplate(userId, 'albums');
			db()
				.update(schema.categories)
				.set({ providerKinds: [kind] })
				.where(eq(schema.categories.id, c.id))
				.run();
			return c;
		};
		const usedBy = (userId: number) =>
			rawDb()
				.prepare(
					'SELECT i.category_id AS cat FROM lastfm_albums l JOIN items i ON i.id = l.item_id WHERE l.user_id = ?'
				)
				.all(userId);
		const a = account();
		const mb = list(a.user.id, 'musicbrainz:album');
		await send(a.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		expect(usedBy(a.user.id)).toEqual([{ cat: mb.id }]);

		const b = account();
		const bigger = list(b.user.id, 'musicbrainz:album');
		createItem(b.user.id, { categoryId: bigger.id, title: 'Blue Lines' });
		const fm = list(b.user.id, 'lastfm:album');
		await send(b.token, trackEvent('media.scrobble', { lastViewedAt: UTS }));
		expect(usedBy(b.user.id)).toEqual([{ cat: fm.id }]);
	});

	it('leaves movies and episodes as they were', async () => {
		const a = account();
		a.movie(603);
		await send(a.token, movieEvent('media.play', 603, { duration: 100 * MIN }));
		expect(live(a.user.id)).toBeTruthy();
		expect(musicPlays(a.user.id)).toHaveLength(0);
	});
});
