import { describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-merge-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const categories = await import('./services/categories');
const items = await import('./services/items');
const { saveShares } = await import('./services/access');
const merge = await import('./services/merge');
const { searchLocal } = await import('./search/local');

let n = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

function setup() {
	const owner = person('Daniel');
	const erin = person('Erin');
	const list = categories.createCategoryFromTemplate(owner.id, 'movies');
	saveShares(owner.id, list.id, [{ userId: erin.id, role: 'edit' }]);
	const make = (title: string, extra: Partial<Parameters<typeof items.createItem>[1]> = {}) =>
		items.createItem(owner.id, { categoryId: list.id, title, ...extra });
	return { owner, erin, list, make };
}

const row = (id: number) =>
	rawDb().prepare('SELECT * FROM items WHERE id = ?').get(id) as Record<string, unknown> | undefined;
// Item notes aren't written any more (they moved onto logs), so a leftover one is set directly
const setNotes = (id: number, notes: string) =>
	rawDb().prepare('UPDATE items SET notes = ? WHERE id = ?').run(notes, id);
const count = (table: string, col: string, id: number) =>
	(rawDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`).get(id) as { n: number }).n;

function log(
	userId: number,
	itemId: number,
	date: string,
	extra: Partial<typeof schema.itemLogs.$inferInsert> = {}
) {
	return db()
		.insert(schema.itemLogs)
		.values({ itemId, userId, date, ...extra })
		.returning()
		.get();
}
function photo(userId: number, values: Partial<typeof schema.images.$inferInsert>) {
	return db()
		.insert(schema.images)
		.values({ userId, kind: 'upload', path: `p/${++n}.jpg`, ...values })
		.returning()
		.get();
}

describe('finding duplicates', () => {
	it('matches names ignoring case, punctuation and accents', () => {
		const h = setup();
		const a = h.make('Amélie');
		const b = h.make('amelie');
		const c = h.make('Spirited Away');
		const groups = merge.findDuplicateGroups(h.owner.id, h.list.id);
		expect(groups).toHaveLength(1);
		expect(groups[0].map((i) => i.id).sort()).toEqual([a.id, b.id].sort());
		expect(groups.flat().some((i) => i.id === c.id)).toBe(false);
	});

	it('orders a group with the most logs first, then the older item', () => {
		const h = setup();
		const a = h.make('Heat');
		const b = h.make('Heat');
		const c = h.make('Heat');
		log(h.owner.id, b.id, '2024-01-01');
		const order = merge.findDuplicateGroups(h.owner.id, h.list.id)[0].map((i) => i.id);
		expect(order[0]).toBe(b.id);
		expect(order.slice(1)).toEqual([a.id, c.id]);
	});

	it('does not offer items linked to different entries, but does offer an unlinked one', () => {
		const h = setup();
		const old = h.make('Dune', { provider: 'tmdb', providerKind: 'movie', providerId: '841' });
		const remake = h.make('Dune', { provider: 'tmdb', providerKind: 'movie', providerId: '438631' });
		expect(merge.findDuplicateGroups(h.owner.id, h.list.id)).toEqual([]);
		const plain = h.make('dune');
		const groups = merge.findDuplicateGroups(h.owner.id, h.list.id);
		expect(groups).toHaveLength(1);
		// Every pair in a group is allowed: the two films never share one
		const ids = groups[0].map((i) => i.id);
		expect(ids).toContain(plain.id);
		expect(ids.includes(old.id) && ids.includes(remake.id)).toBe(false);
	});

	it('offers two items linked to the same entry', () => {
		const h = setup();
		// (The unique index stops this for one owner, so use different providers' kinds: same key on paper)
		h.make('Alien', { provider: 'tmdb', providerKind: 'movie', providerId: '348' });
		h.make('Alien', { provider: 'tmdb', providerKind: 'movie', providerId: null });
		expect(merge.findDuplicateGroups(h.owner.id, h.list.id)).toHaveLength(1);
	});

	it('stops offering a pair once dismissed, even in a group of three', () => {
		const h = setup();
		const a = h.make('Up');
		const b = h.make('Up');
		merge.dismissDuplicates(h.owner.id, h.list.id, [b.id, a.id]);
		expect(
			rawDb().prepare('SELECT item_id_a AS a, item_id_b AS b FROM dismissed_duplicates').all()
		).toContainEqual({
			a: Math.min(a.id, b.id),
			b: Math.max(a.id, b.id)
		});
		expect(merge.findDuplicateGroups(h.owner.id, h.list.id)).toEqual([]);
		const c = h.make('Up');
		const groups = merge.findDuplicateGroups(h.owner.id, h.list.id);
		expect(groups).toHaveLength(1);
		const ids = groups[0].map((i) => i.id);
		expect(ids).toContain(c.id);
		expect(ids.includes(a.id) && ids.includes(b.id)).toBe(false);
	});

	it('drops a dismissal when either item is deleted', async () => {
		const h = setup();
		const a = h.make('Up');
		const b = h.make('Up');
		merge.dismissDuplicates(h.owner.id, h.list.id, [a.id, b.id]);
		await items.deleteItem(h.owner.id, a.id);
		expect(count('dismissed_duplicates', 'category_id', h.list.id)).toBe(0);
	});

	it('is for the list owner only', () => {
		const h = setup();
		h.make('Up');
		h.make('Up');
		expect(() => merge.findDuplicateGroups(h.erin.id, h.list.id)).toThrow();
		expect(() => merge.dismissDuplicates(h.erin.id, h.list.id, [1, 2])).toThrow();
	});
});

describe('merging', () => {
	it('moves logs, photos, tags, plays, check-ins, releases and the Last.fm link, then deletes the other item', () => {
		const h = setup();
		const keep = h.make('Heat');
		const drop = h.make('heat');
		items.writeTags(h.owner.id, keep.id, ['crime']);
		items.writeTags(h.owner.id, drop.id, ['crime', 'classic']);
		const l1 = log(h.owner.id, drop.id, '2024-05-01');
		log(h.owner.id, keep.id, '2023-01-01');
		const logPhoto = photo(h.owner.id, { logId: l1.id });
		const itemPhoto = photo(h.owner.id, { itemId: drop.id });
		db()
			.insert(schema.episodeWatches)
			.values({ userId: h.owner.id, itemId: drop.id, season: 1, episode: 1 })
			.run();
		db()
			.insert(schema.checkins)
			.values({
				userId: h.owner.id,
				itemId: drop.id,
				checkedInAt: 1,
				date: '2024-05-01',
				durationMs: 1,
				endsAt: 2,
				endedAt: 2,
				outcome: 'auto'
			})
			.run();
		db()
			.insert(schema.releases)
			.values({ userId: h.owner.id, itemId: drop.id, kind: 'movie', date: '2025-01-01' })
			.run();
		const album = db()
			.insert(schema.lastfmAlbums)
			.values({ userId: h.owner.id, key: 'a|b', artist: 'a', title: 'b', itemId: drop.id })
			.returning()
			.get();

		const s = merge.mergeItems(h.owner.id, keep.id, drop.id);

		expect(s).toMatchObject({ logs: 1, photos: 2, tags: 1, episodes: 1, checkins: 1, releases: 1 });
		expect(row(drop.id)).toBeUndefined();
		expect(count('item_logs', 'item_id', keep.id)).toBe(2);
		expect(count('images', 'item_id', keep.id)).toBe(1);
		expect(rawDb().prepare('SELECT item_id FROM item_logs WHERE id = ?').get(l1.id)).toEqual({
			item_id: keep.id
		});
		expect(rawDb().prepare('SELECT id FROM images WHERE id = ?').get(logPhoto.id)).toBeTruthy();
		expect(rawDb().prepare('SELECT item_id FROM images WHERE id = ?').get(itemPhoto.id)).toEqual({
			item_id: keep.id
		});
		expect(items.getItemTags(keep.id).sort()).toEqual(['classic', 'crime']);
		expect(count('episode_watches', 'item_id', keep.id)).toBe(1);
		expect(count('checkins', 'item_id', keep.id)).toBe(1);
		expect(count('releases', 'item_id', keep.id)).toBe(1);
		expect(rawDb().prepare('SELECT item_id FROM lastfm_albums WHERE id = ?').get(album.id)).toEqual({
			item_id: keep.id
		});
		// last logged is recomputed over both piles
		expect(row(keep.id)!.last_logged_at).toBe('2024-05-01');
	});

	it('keeps its own details and fills blank ones; leftover notes are joined; custom fields fill', () => {
		const h = setup();
		const keep = h.make('Heat', { subtitle: 'Mann', custom: { a: 'x', b: '' } });
		const drop = h.make('Heat', {
			subtitle: 'Other',
			description: 'A heist.',
			barcode: '123',
			externalUrl: 'https://example.com',
			metadata: { year: '1995' },
			custom: { a: 'y', b: 'filled', c: 3 },
			favorite: true,
			status: 'completed'
		});
		setNotes(keep.id, 'mine');
		setNotes(drop.id, 'theirs');
		// The dropped item's rated log moves over, so the kept item is rated by it
		log(h.owner.id, drop.id, '2024-01-01', { rating: 80 });
		merge.mergeItems(h.owner.id, keep.id, drop.id);
		const r = row(keep.id)!;
		expect(r.subtitle).toBe('Mann');
		expect(r.description).toBe('A heist.');
		expect(r.barcode).toBe('123');
		expect(r.notes).toBe('mine\n\ntheirs');
		expect(r.external_url).toBe('https://example.com');
		expect(JSON.parse(r.metadata as string)).toEqual({ year: '1995' });
		expect(JSON.parse(r.custom as string)).toEqual({ a: 'x', b: 'filled', c: 3 });
		expect(r.rating).toBe(80);
		expect(r.favorite).toBe(1);
		expect(r.status).toBe('completed');
	});

	it('does not repeat identical notes, keeps its own status, and rates by both items’ logs together', () => {
		const h = setup();
		const keep = h.make('Heat', { status: 'planned' });
		const drop = h.make('Heat', { status: 'completed' });
		setNotes(keep.id, 'same');
		setNotes(drop.id, 'same');
		log(h.owner.id, keep.id, '2024-01-01', { rating: 50 });
		log(h.owner.id, drop.id, '2024-02-02', { rating: 90 });
		merge.mergeItems(h.owner.id, keep.id, drop.id);
		const r = row(keep.id)!;
		expect(r.notes).toBe('same');
		// The average of the logs they have now, not either item's old rating
		expect(r.rating).toBe(70);
		expect(r.status).toBe('planned');
	});

	it('takes the provider link, cover and releases when the kept item has none (unique link respected)', () => {
		const h = setup();
		const keep = h.make('Dune');
		const drop = h.make('Dune', { provider: 'tmdb', providerKind: 'movie', providerId: '841' });
		const cover = photo(h.owner.id, { itemId: drop.id });
		db().update(schema.items).set({ coverImageId: cover.id }).where(eqId(drop.id)).run();
		db()
			.insert(schema.releases)
			.values({ userId: h.owner.id, itemId: drop.id, kind: 'movie', date: '2025-01-01' })
			.run();
		merge.mergeItems(h.owner.id, keep.id, drop.id);
		const r = row(keep.id)!;
		expect([r.provider, r.provider_kind, r.provider_id]).toEqual(['tmdb', 'movie', '841']);
		expect(r.cover_image_id).toBe(cover.id);
		expect(count('releases', 'item_id', keep.id)).toBe(1);
	});

	it('keeps its own provider link and release dates when both have one', () => {
		const h = setup();
		const keep = h.make('Dune', { provider: 'tmdb', providerKind: 'movie', providerId: '1' });
		const drop = h.make('Dune', { provider: 'tmdb', providerKind: 'movie', providerId: '2' });
		db()
			.insert(schema.releases)
			.values({ userId: h.owner.id, itemId: keep.id, kind: 'movie', date: '2025-01-01' })
			.run();
		db()
			.insert(schema.releases)
			.values({ userId: h.owner.id, itemId: drop.id, kind: 'movie', date: '2026-01-01' })
			.run();
		const s = merge.mergeItems(h.owner.id, keep.id, drop.id);
		expect(row(keep.id)!.provider_id).toBe('1');
		expect(s.releases).toBe(0);
		expect(rawDb().prepare('SELECT date FROM releases WHERE item_id = ?').all(keep.id)).toEqual([
			{ date: '2025-01-01' }
		]);
	});

	it('skips undated episode plays the kept item already has, and moves dated ones with their log', () => {
		const h = setup();
		const keep = h.make('Show');
		const drop = h.make('Show');
		const w = (itemId: number, season: number, episode: number, logId: number | null = null) =>
			db().insert(schema.episodeWatches).values({ userId: h.owner.id, itemId, season, episode, logId }).run();
		w(keep.id, 1, 1);
		w(drop.id, 1, 1); // already there: skipped
		w(drop.id, 1, 2); // new: moves
		const dated = log(h.owner.id, drop.id, '2024-02-02');
		w(drop.id, 1, 1, dated.id); // a rewatch with its own log: moves with the log
		const s = merge.mergeItems(h.owner.id, keep.id, drop.id);
		expect(s.episodes).toBe(2);
		expect(count('episode_watches', 'item_id', keep.id)).toBe(3);
		expect(
			rawDb().prepare('SELECT COUNT(*) AS n FROM episode_watches WHERE log_id = ?').get(dated.id)
		).toEqual({ n: 1 });
	});

	// Imported plays have no log, and may have a date of their own
	const play = (userId: number, itemId: number, watchedAt: string | null, logId: number | null = null) =>
		db()
			.insert(schema.episodeWatches)
			.values({ userId, itemId, season: 1, episode: 1, watchedAt, logId })
			.run();
	const playDates = (itemId: number) =>
		rawDb()
			.prepare(
				`SELECT COALESCE(l.date, w.watched_at) AS date FROM episode_watches w
				 LEFT JOIN item_logs l ON l.id = w.log_id WHERE w.item_id = ? ORDER BY date`
			)
			.all(itemId)
			.map((r) => (r as { date: string | null }).date);

	it.each([
		['keeps a dated import beside an undated mark', null, '2023-03-04', [null, '2023-03-04']],
		['keeps imports of two different dates', '2022-01-02', '2023-03-04', ['2022-01-02', '2023-03-04']],
		['counts an import of the same date once', '2023-03-04', '2023-03-04', ['2023-03-04']],
		['drops an undated mark beside a dated import', '2023-03-04', null, ['2023-03-04']]
	])('%s', (_, onKeep, onDrop, expected) => {
		const h = setup();
		const keep = h.make('Heat');
		const drop = h.make('Heat');
		play(h.owner.id, keep.id, onKeep);
		play(h.owner.id, drop.id, onDrop);
		merge.mergeItems(h.owner.id, keep.id, drop.id);
		expect(playDates(keep.id)).toEqual(expected);
	});

	it('counts an import once when the kept item has a log of the same date', () => {
		const h = setup();
		const keep = h.make('Heat');
		const drop = h.make('Heat');
		play(h.owner.id, keep.id, null, log(h.owner.id, keep.id, '2023-03-04').id);
		play(h.owner.id, drop.id, '2023-03-04');
		play(h.erin.id, drop.id, '2023-03-04'); // someone else's play is their own
		merge.mergeItems(h.owner.id, keep.id, drop.id);
		expect(playDates(keep.id)).toEqual(['2023-03-04', '2023-03-04']);
		expect(count('episode_watches', 'user_id', h.erin.id)).toBe(1);
	});

	it('moves everyone’s progress: alone it moves, on both the kept one wins and blanks fill', () => {
		const h = setup();
		const vic = person('Vic');
		saveShares(h.owner.id, h.list.id, [
			{ userId: h.erin.id, role: 'edit' },
			{ userId: vic.id, role: 'view' }
		]);
		const keep = h.make('Heat');
		const drop = h.make('Heat');
		const at = new Date();
		const prog = (itemId: number, userId: number, v: Partial<typeof schema.itemProgress.$inferInsert>) =>
			db()
				.insert(schema.itemProgress)
				.values({ itemId, userId, updatedAt: at, ...v })
				.run();
		prog(keep.id, h.erin.id, { notes: 'e1' });
		prog(drop.id, h.erin.id, { status: 'completed', favorite: true, notes: 'e2' });
		prog(drop.id, vic.id, {});
		// Ratings come from each person's logs: Erin's two logs are averaged, Vic's one moves over
		log(vic.id, drop.id, '2024-03-03', { rating: 90 });
		log(h.erin.id, drop.id, '2024-04-04', { rating: 30 });
		log(h.erin.id, keep.id, '2024-01-01', { rating: 70 });

		const s = merge.mergeItems(h.owner.id, keep.id, drop.id);

		expect(s.people).toBe(2);
		expect(items.getItem(h.erin.id, keep.id)).toMatchObject({
			rating: 50,
			status: 'completed',
			favorite: true,
			notes: 'e1\n\ne2',
			lastLoggedAt: '2024-04-04'
		});
		expect(items.getItem(vic.id, keep.id)).toMatchObject({ rating: 90, lastLoggedAt: '2024-03-03' });
		expect(count('item_progress', 'item_id', keep.id)).toBe(2);
	});

	it('removes the dropped item from the search index and indexes the kept one with the moved description and log notes', () => {
		const h = setup();
		const keep = h.make('Heat');
		const drop = h.make('Heat Wave', { description: 'zebrafish' });
		expect(searchLocal(h.owner.id, 'zebrafish').map((x) => x.id)).toEqual([drop.id]);
		log(h.owner.id, drop.id, '2024-01-01', { notes: 'quokka' });
		merge.mergeItems(h.owner.id, keep.id, drop.id);
		expect(searchLocal(h.owner.id, 'zebrafish').map((x) => x.id)).toEqual([keep.id]);
		expect(searchLocal(h.owner.id, 'quokka').map((x) => x.id)).toEqual([keep.id]);
		expect(searchLocal(h.owner.id, 'wave')).toEqual([]);
	});

	it('refuses non-owners, other lists and the same item, changing nothing', () => {
		const h = setup();
		const keep = h.make('Heat');
		const drop = h.make('Heat');
		const other = categories.createCategoryFromTemplate(h.owner.id, 'books');
		const elsewhere = items.createItem(h.owner.id, { categoryId: other.id, title: 'Heat' });
		const status = (fn: () => unknown) => {
			try {
				fn();
			} catch (e) {
				return (e as { status: number }).status;
			}
			return null;
		};
		expect(status(() => merge.mergeItems(h.erin.id, keep.id, drop.id))).toBe(403);
		expect(status(() => merge.mergeItems(person('Stranger').id, keep.id, drop.id))).toBe(404);
		expect(status(() => merge.mergeItems(h.owner.id, keep.id, elsewhere.id))).toBe(400);
		expect(status(() => merge.mergeItems(h.owner.id, keep.id, keep.id))).toBe(400);
		expect(status(() => merge.mergeItems(h.owner.id, keep.id, 99999))).toBe(404);
		expect(row(drop.id)).toBeTruthy();
		expect(row(elsewhere.id)).toBeTruthy();
	});

	it('merges a whole group into the kept item, all or none', () => {
		const h = setup();
		const a = h.make('Up');
		const b = h.make('Up');
		const c = h.make('Up');
		log(h.owner.id, b.id, '2024-01-01');
		log(h.owner.id, c.id, '2024-02-02');
		const s = merge.mergeGroup(h.owner.id, a.id, [b.id, c.id]);
		expect(s.logs).toBe(2);
		expect(count('item_logs', 'item_id', a.id)).toBe(2);
		expect(row(b.id)).toBeUndefined();
		expect(row(c.id)).toBeUndefined();
		expect(() => merge.mergeGroup(h.owner.id, a.id, [a.id])).toThrow();
	});

	it('suggests same-name items and searches titles for merge candidates', () => {
		const h = setup();
		const a = h.make('Heat');
		const b = h.make('heat!');
		h.make('Heathers');
		expect(merge.mergeCandidates(h.owner.id, a.id, '').map((c) => c.id)).toEqual([b.id]);
		expect(merge.mergeCandidates(h.owner.id, a.id, '')[0]).toMatchObject({
			imageUrl: null,
			rating: b.rating
		});
		expect(merge.mergeCandidates(h.owner.id, a.id, 'heat').map((c) => c.title)).toEqual([
			'heat!',
			'Heathers'
		]);
		expect(() => merge.mergeCandidates(h.erin.id, a.id, '')).toThrow();
	});
});

import { eq } from 'drizzle-orm';
const eqId = (id: number) => eq(schema.items.id, id);
