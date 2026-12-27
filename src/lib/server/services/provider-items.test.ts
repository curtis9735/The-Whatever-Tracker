import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-provider-items-'));
	// Made-up keys: no real API is called, fetch is replaced in these tests
	return {
		env: {
			DATA_DIR: dir,
			MIGRATIONS_DIR: path.resolve('drizzle'),
			TMDB_API_KEY: 'test-key',
			IGDB_CLIENT_ID: 'test-id',
			IGDB_CLIENT_SECRET: 'test-secret',
			BGG_API_TOKEN: 'test-token',
			MUSICBRAINZ_CONTACT: 'test@example.com',
			LASTFM_API_KEY: '0123456789abcdef0123456789abcdef'
		}
	};
});
vi.mock('../providers/artist-images', async (orig) => ({
	...(await orig<typeof import('../providers/artist-images')>()),
	artistImage: vi.fn(async () => null)
}));

const { db, schema } = await import('../db');
const categories = await import('./categories');
const items = await import('./items');
const { addFromProvider, fetchDetails, linkToProvider, refreshMetadata } = await import('./provider-items');
const { setMusicbrainzMinInterval } = await import('../providers/musicbrainz');
const { lastfmAlbumId, lastfmArtistId } = await import('../album-match');
setMusicbrainzMinInterval(0);

/** What the pretend sources say right now; a test changes it between asks */
let text = 'Old text';
let mbid: string | undefined;
let olSearchDown = false;
const MBID = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';
const OTHER_MBID = 'b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => {
	text = 'Old text';
	mbid = undefined;
	olSearchDown = false;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const u = new URL(String(input));
			const last = u.pathname.split('/').pop()!;
			switch (u.hostname) {
				case 'api.themoviedb.org':
					return json({ id: Number(last), title: text, name: text, overview: text });
				case 'id.twitch.tv':
					return json({ access_token: 't', expires_in: 3600 });
				case 'api.igdb.com':
					return json([{ id: 1, name: 'Game', summary: text }]);
				case 'boardgamegeek.com':
					return new Response(
						`<items><item type="boardgame" id="${u.searchParams.get('id')}"><name type="primary" value="Game"/><description>${text}</description></item></items>`
					);
				case 'musicbrainz.org':
					return json({ id: last, name: text, title: text });
				case 'ws.audioscrobbler.com':
					return u.searchParams.get('method') === 'album.getInfo'
						? json({ album: { name: 'Album', artist: 'Band', wiki: { summary: text } } })
						: json({ artist: { name: u.searchParams.get('artist'), mbid, bio: { summary: text } } });
				case 'openlibrary.org':
					if (u.pathname !== '/search.json') return json({ title: 'Book', description: text });
					if (olSearchDown) return new Response('down', { status: 500 });
					return json({ docs: [{ key: '/works/OL1W', title: 'Book', author_name: [text] }] });
				default:
					return new Response('{}', { status: 404 });
			}
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
function list(template: string) {
	const user = db()
		.insert(schema.users)
		.values({ username: `u${++n}`, displayName: 'U', passwordHash: 'x' })
		.returning()
		.get();
	return { user, category: categories.createCategoryFromTemplate(user.id, template) };
}

const add = (userId: number, categoryId: number, provider: string, kind: string, id: string) =>
	addFromProvider(userId, { provider, kind, id, categoryId, status: null, rating: null, logDate: null });

describe('a forced look-up asks the source again', () => {
	it.each([
		['tmdb', 'movie', '11'],
		['tmdb', 'tv', '12'],
		['igdb', 'game', '1'],
		['bgg', 'boardgame', '13'],
		['musicbrainz', 'artist', MBID],
		['musicbrainz', 'album', MBID],
		['lastfm', 'album', lastfmAlbumId('Band', 'Album')],
		['lastfm', 'artist', lastfmArtistId('Band')],
		['openlibrary', 'book', 'OL1W']
	])('%s %s', async (provider, kind, id) => {
		const first = await fetchDetails(provider, kind, id);
		text = 'New text';
		// Previewing, adding and linking stay on the saved answer
		expect(await fetchDetails(provider, kind, id)).toEqual(first);
		const forced = await fetchDetails(provider, kind, id, undefined, { force: true });
		expect(JSON.stringify(forced)).toContain('New text');
	});

	it('Open Library: a forced look-up that can’t get the author fails rather than dropping it', async () => {
		await fetchDetails('openlibrary', 'book', 'OL2W');
		olSearchDown = true;
		await expect(fetchDetails('openlibrary', 'book', 'OL2W', undefined, { force: true })).rejects.toThrow();
	});
});

describe('Refresh details', () => {
	it('picks up what the source changed since the item was added', async () => {
		const { user, category } = list('movies');
		const { id } = await add(user.id, category.id, 'tmdb', 'movie', '2001');
		expect(items.getItem(user.id, id).description).toBe('Old text');
		text = 'New text';
		await refreshMetadata(user.id, id);
		expect(items.getItem(user.id, id).description).toBe('New text');
	});

	it('keeps a saved MusicBrainz ID the source leaves out; a relink replaces it', async () => {
		const { user, category } = list('concerts');
		const itemId = items.createItem(user.id, {
			categoryId: category.id,
			title: 'Band',
			provider: 'lastfm',
			providerKind: 'artist',
			providerId: lastfmArtistId('Keeper'),
			metadata: { mbid: MBID }
		}).id;
		const saved = () => items.getItem(user.id, itemId).metadata?.mbid;

		await refreshMetadata(user.id, itemId);
		expect(saved()).toBe(MBID);

		// One the source does give wins
		mbid = OTHER_MBID;
		await refreshMetadata(user.id, itemId);
		expect(saved()).toBe(OTHER_MBID);

		mbid = undefined;
		await linkToProvider(user.id, itemId, { provider: 'lastfm', kind: 'artist', id: lastfmArtistId('Else') });
		expect(saved()).toBeUndefined();
	});
});
