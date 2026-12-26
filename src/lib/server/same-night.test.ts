import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-same-night-'));
	return {
		env: {
			DATA_DIR: dir,
			MIGRATIONS_DIR: path.resolve('drizzle'),
			SETLISTFM_API_KEY: 'test-key',
			MUSICBRAINZ_CONTACT: 'test@example.com'
		}
	};
});

const { db, rawDb, schema } = await import('./db');
const { nightSearchUrl, searchNight, sameVenue } = await import('./providers/setlistfm');
const { addOthersThatNight, othersThatNight } = await import('./services/same-night');
const items = await import('./services/items');
const { createCategoryFromTemplate, getCategoryById } = await import('./services/categories');
const { saveShares } = await import('./services/access');

afterEach(() => vi.unstubAllGlobals());

const mbid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Fake {
	id: string;
	artist: string;
	mbid?: string;
	songs?: number;
	venue?: string;
	venueId?: string;
	city?: string;
}

let day = 0;
/** A date of its own, so cached answers never cross tests */
const nextDate = () => new Date(Date.UTC(2020, 0, ++day)).toISOString().slice(0, 10);

const raw = (date: string, f: Fake) => ({
	id: f.id,
	eventDate: date.split('-').reverse().join('-'),
	artist: { mbid: f.mbid ?? '', name: f.artist },
	venue: {
		id: f.venueId ?? 'v1',
		name: f.venue ?? 'The Vogue',
		city: { name: f.city ?? 'Indianapolis', stateCode: 'IN', country: { code: 'US' } }
	},
	sets: { set: [{ song: Array.from({ length: f.songs ?? 0 }, (_, i) => ({ name: `Song ${i}` })) }] }
});

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** setlist.fm lists these; MusicBrainz works unless told otherwise */
function serve(date: string, acts: Fake[], { musicbrainz = true } = {}) {
	const fetchMock = vi.fn(async (input: string | URL) => {
		const url = new URL(String(input));
		if (url.hostname === 'api.setlist.fm') {
			return ok({ total: acts.length, itemsPerPage: 20, setlist: acts.map((a) => raw(date, a)) });
		}
		if (url.hostname === 'musicbrainz.org' && musicbrainz) {
			const id = url.pathname.split('/').pop()!;
			return ok({ id, name: acts.find((a) => a.mbid === id)?.artist, type: 'Group' });
		}
		return new Response('{}', { status: 404 });
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

let people = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++people}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

function household() {
	const owner = person('Daniel');
	const editor = person('Erin');
	const viewer = person('Vic');
	const list = createCategoryFromTemplate(owner.id, 'concerts');
	saveShares(owner.id, list.id, [
		{ userId: editor.id, role: 'edit' },
		{ userId: viewer.id, role: 'view' }
	]);
	const add = (title: string, extra: Record<string, unknown> = {}) =>
		items.createItem(owner.id, { categoryId: list.id, title, ...extra });
	const show = (userId: number, itemId: number, date: string, location = 'The Vogue, Indianapolis, IN') =>
		items.addLog(userId, itemId, { date, location }, list.statuses);
	const count = () =>
		(rawDb().prepare('SELECT COUNT(*) AS n FROM items WHERE category_id = ?').get(list.id) as { n: number })
			.n;
	return { owner, editor, viewer, list, add, show, count };
}

const logsOf = (userId: number, itemId: number) =>
	items.getItemDetail(userId, itemId).logs.filter((l) => l.userId === userId);

describe('the venue search', () => {
	it('searches by venue ID, or by venue name and city without the state', () => {
		const byId = nightSearchUrl({ date: '2026-10-10', venueId: '6bd6ca6e', venue: 'The Vogue' }, 2);
		expect(byId.searchParams.get('venueId')).toBe('6bd6ca6e');
		expect(byId.searchParams.get('venueName')).toBeNull();
		expect(byId.searchParams.get('date')).toBe('10-10-2026');
		expect(byId.searchParams.get('p')).toBe('2');
		const byName = nightSearchUrl({ date: '2026-10-10', venue: 'The Vogue', city: 'Indianapolis, IN' });
		expect(byName.searchParams.get('venueName')).toBe('The Vogue');
		expect(byName.searchParams.get('cityName')).toBe('Indianapolis');
		expect(byName.searchParams.get('artistName')).toBeNull();
	});

	it('keeps only the same venue on the same date', async () => {
		const date = nextDate();
		serve(date, [
			{ id: 'aaaa', artist: 'A' },
			{ id: 'bbbb', artist: 'B', venue: 'Vogue' },
			{ id: 'cccc', artist: 'C', venue: 'The Vogue Lounge' },
			{ id: 'dddd', artist: 'D', city: 'Chicago' }
		]);
		const q = { date, venue: 'the vogue', city: 'Indianapolis, IN' };
		const { events, capped } = await searchNight(q);
		expect(events.map((e) => e.id)).toEqual(['aaaa', 'bbbb']);
		expect(events[0].venueId).toBe('v1');
		expect(capped).toBe(false);
		expect(sameVenue(q, { ...events[0], date: '1999-01-01' })).toBe(false);
		expect(sameVenue({ ...q, venueId: 'other' }, events[0])).toBe(false);
	});

	it('stops after five pages and says so, without repeats', async () => {
		const date = nextDate();
		const fetchMock = vi.fn(async (_url: URL) =>
			ok({ total: 500, itemsPerPage: 20, setlist: [raw(date, { id: 'aaaa', artist: 'A' })] })
		);
		vi.stubGlobal('fetch', fetchMock);
		const { events, capped } = await searchNight({ date, venue: 'The Vogue' });
		expect(fetchMock).toHaveBeenCalledTimes(5);
		expect(fetchMock.mock.calls.map(([u]) => u.searchParams.get('p'))).toEqual(['1', '2', '3', '4', '5']);
		expect(events).toHaveLength(1);
		expect(capped).toBe(true);
	}, 20_000);
});

describe('who else played', () => {
	it('leaves out the artist, shows already logged and second sets, and matches the list', async () => {
		const h = household();
		const date = nextDate();
		const headliner = h.add('Headliner');
		const log = h.show(h.owner.id, headliner.id, date);
		const logged = h.add('Logged Band');
		h.show(h.owner.id, logged.id, date);
		h.add('Beyonce');
		h.add('Renamed by hand', { provider: 'musicbrainz', providerKind: 'artist', providerId: mbid(1) });
		h.add('Something else', {
			provider: 'lastfm',
			providerKind: 'artist',
			providerId: 'x',
			metadata: { mbid: mbid(2) }
		});
		serve(date, [
			{ id: 'aaaa', artist: 'The Headliner', songs: 3 },
			{ id: 'bbbb', artist: 'Logged Band' },
			{ id: 'cccc', artist: 'The Beyoncé' },
			{ id: 'dddd', artist: 'By Id', mbid: mbid(1) },
			{ id: 'eeee', artist: 'By Metadata', mbid: mbid(2) },
			{ id: 'ffff', artist: 'Two Sets', songs: 1 },
			{ id: 'abab', artist: 'Two Sets', songs: 4 }
		]);
		const found = await othersThatNight(h.owner.id, log.id);
		expect(found.status).toBe('ok');
		expect(found.acts.map((a) => [a.name, a.songs, a.inList])).toEqual([
			['By Id', 0, true],
			['By Metadata', 0, true],
			['The Beyoncé', 0, true],
			['Two Sets', 4, false]
		]);
	});

	it('is only for your own show, in a list with setlists', async () => {
		const h = household();
		const date = nextDate();
		const item = h.add('Headliner');
		const log = h.show(h.owner.id, item.id, date);
		const fetchMock = serve(date, []);
		await expect(othersThatNight(h.editor.id, log.id)).rejects.toMatchObject({ status: 404 });
		await expect(addOthersThatNight(h.editor.id, log.id, ['aaaa'])).rejects.toMatchObject({ status: 404 });

		const bare = items.addLog(h.owner.id, item.id, { date }, h.list.statuses);
		expect((await othersThatNight(h.owner.id, bare.id)).status).toBe('no-venue');

		rawDb()
			.prepare('UPDATE categories SET provider_kinds = \'["lastfm:artist"]\' WHERE id = ?')
			.run(h.list.id);
		expect(getCategoryById(h.owner.id, h.list.id).category.providerKinds).toEqual(['lastfm:artist']);
		expect((await othersThatNight(h.owner.id, log.id)).status).toBe('off');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('asks for the city when a venue name is in two towns', async () => {
		const h = household();
		const date = nextDate();
		const log = h.show(h.owner.id, h.add('Headliner').id, date, 'The Vogue');
		serve(date, [
			{ id: 'aaaa', artist: 'A' },
			{ id: 'bbbb', artist: 'B', venueId: 'v2', city: 'Chicago' }
		]);
		expect((await othersThatNight(h.owner.id, log.id)).status).toBe('ambiguous');
	});
});

describe('adding the acts you saw', () => {
	it('creates the artist, links it, attaches the setlist, and does it only once', async () => {
		const h = household();
		const date = nextDate();
		const log = h.show(h.owner.id, h.add('Headliner').id, date);
		serve(date, [
			{ id: 'aaaa', artist: 'Opener', mbid: mbid(11), songs: 2 },
			{ id: 'bbbb', artist: 'Local Band' }
		]);
		const first = await addOthersThatNight(h.owner.id, log.id, ['aaaa', 'bbbb']);
		expect(first.failed).toEqual([]);
		expect(first.added.map((a) => a.name)).toEqual(['Local Band', 'Opener']);
		const opener = items.getItem(h.owner.id, first.added[1].itemId);
		expect(opener).toMatchObject({ provider: 'musicbrainz', providerId: mbid(11), status: 'seen' });
		const [show] = logsOf(h.owner.id, opener.id);
		expect(show).toMatchObject({ date, location: 'The Vogue, Indianapolis, IN', rating: null });
		expect((show.external as { setlist: { id: string } }).setlist.id).toBe('aaaa');

		const again = await addOthersThatNight(h.owner.id, log.id, ['aaaa', 'bbbb']);
		expect(again).toEqual({ added: [], failed: [] });
		expect(logsOf(h.owner.id, opener.id)).toHaveLength(1);
		expect(h.count()).toBe(3);
		expect(await othersThatNight(h.owner.id, log.id)).toMatchObject({ acts: [], saved: 2 });
	}, 20_000);

	it('two taps at once still add one show', async () => {
		const h = household();
		const date = nextDate();
		const log = h.show(h.owner.id, h.add('Headliner').id, date);
		serve(date, [{ id: 'aaaa', artist: 'Opener' }]);
		const [a, b] = await Promise.all([
			addOthersThatNight(h.owner.id, log.id, ['aaaa']),
			addOthersThatNight(h.owner.id, log.id, ['aaaa'])
		]);
		expect(a.added.length + b.added.length).toBe(1);
		expect(h.count()).toBe(2);
	});

	it('saves the show under the plain name when the artist look-up fails', async () => {
		const h = household();
		const date = nextDate();
		const log = h.show(h.owner.id, h.add('Headliner').id, date);
		serve(date, [{ id: 'aaaa', artist: 'Opener', mbid: mbid(21) }], { musicbrainz: false });
		const { added } = await addOthersThatNight(h.owner.id, log.id, ['aaaa']);
		const item = items.getItem(h.owner.id, added[0].itemId);
		expect(item).toMatchObject({ title: 'Opener', provider: null });
		expect(logsOf(h.owner.id, item.id)).toHaveLength(1);
	}, 20_000);

	it('lets view-only people add only artists already in the list', async () => {
		const h = household();
		const date = nextDate();
		const headliner = h.add('Headliner');
		const known = h.add('Known');
		const log = h.show(h.viewer.id, headliner.id, date);
		serve(date, [
			{ id: 'aaaa', artist: 'Known' },
			{ id: 'bbbb', artist: 'Stranger' }
		]);
		expect((await othersThatNight(h.viewer.id, log.id)).canEdit).toBe(false);
		const r = await addOthersThatNight(h.viewer.id, log.id, ['aaaa', 'bbbb']);
		expect(r.added).toEqual([{ itemId: known.id, name: 'Known' }]);
		expect(r.failed).toEqual([
			{ id: 'bbbb', name: 'Stranger', message: 'Only people who can edit this list can add new artists' }
		]);
		expect(h.count()).toBe(2);
		expect(logsOf(h.viewer.id, known.id)).toHaveLength(1);
		expect(logsOf(h.owner.id, known.id)).toHaveLength(0);
	});

	it('refuses setlists that are not from that night', async () => {
		const h = household();
		const date = nextDate();
		const log = h.show(h.owner.id, h.add('Headliner').id, date);
		serve(date, [{ id: 'aaaa', artist: 'Opener' }]);
		await expect(addOthersThatNight(h.owner.id, log.id, ['aaaa', 'ffff'])).rejects.toMatchObject({
			status: 400
		});
		expect(h.count()).toBe(1);
	});
});
