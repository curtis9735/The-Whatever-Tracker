import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-upnext-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const { createCategoryFromTemplate, getCategoryById, uniqueStatusKeys, updateCategory } =
	await import('./services/categories');
const { saveShares, setMyListSettings } = await import('./services/access');
const { setProgress } = await import('./services/items/crud');
const { upNext } = await import('./services/up-next');
const { countsAsStarted } = await import('$lib/status');
const { addLog, createItem, itemStrip, recentActivity } = await import('./services/items');

describe('Up next on the home page', () => {
	const user = db()
		.insert(schema.users)
		.values({ username: 'daniel', displayName: 'Daniel', passwordHash: 'x' })
		.returning()
		.get();
	const movies = createCategoryFromTemplate(user.id, 'movies');
	const whiskey = createCategoryFromTemplate(user.id, 'whiskey');

	createItem(user.id, { categoryId: movies.id, title: 'Dune', status: 'planning' });
	// A big imported wish list, all updated more recently than the movie
	for (let i = 0; i < 320; i++) {
		createItem(user.id, {
			categoryId: whiskey.id,
			title: `Whiskey ${i}`,
			status: 'wishlist',
			favorite: i === 0
		});
	}

	const titles = () => itemStrip(user.id, 'planned', 400).map((r) => r.title);

	it('shows planned items from every list by default', () => {
		expect(getCategoryById(user.id, whiskey.id).category.showUpNext).toBe(true);
		expect(titles()).toContain('Whiskey 319');
	});

	it('leaves out a list that has it turned off, without crowding out the others', () => {
		const { category } = getCategoryById(user.id, whiskey.id);
		updateCategory(user.id, whiskey.id, {
			name: category.name,
			icon: category.icon,
			color: category.color,
			statuses: category.statuses,
			providerKinds: category.providerKinds,
			showUpNext: false
		});
		expect(titles()).toEqual(['Dune']);
	});

	it('still shows favorites from that list', () => {
		expect(itemStrip(user.id, 'favorites').map((r) => r.title)).toEqual(['Whiskey 0']);
	});

	it('keeps the setting when a list is saved without mentioning it', () => {
		const { category } = getCategoryById(user.id, whiskey.id);
		updateCategory(user.id, whiskey.id, {
			name: 'Snug Whiskey List',
			icon: category.icon,
			color: category.color,
			statuses: category.statuses,
			providerKinds: category.providerKinds
		});
		expect(getCategoryById(user.id, whiskey.id).category.showUpNext).toBe(false);
	});
});

describe('Up next after a big last.fm import', () => {
	const user = db()
		.insert(schema.users)
		.values({ username: 'listener', displayName: 'Listener', passwordHash: 'x' })
		.returning()
		.get();
	const albums = createCategoryFromTemplate(user.id, 'albums');

	it('still shows planned albums when 500 newer listened ones fill the list', () => {
		for (const t of ['Wish A', 'Wish B', 'Wish C']) {
			createItem(user.id, { categoryId: albums.id, title: t, status: 'to-listen' });
		}
		for (let i = 0; i < 500; i++)
			createItem(user.id, { categoryId: albums.id, title: `Heard ${i}`, status: 'listened' });
		// Every imported album is newer than the wish list
		rawDb().prepare("UPDATE items SET updated_at = updated_at + 100000 WHERE status = 'listened'").run();
		expect(
			itemStrip(user.id, 'planned', 12)
				.map((r) => r.title)
				.sort()
		).toEqual(['Wish A', 'Wish B', 'Wish C']);
	});

	it('leaves imported listening out of recent activity', () => {
		const item = createItem(user.id, { categoryId: albums.id, title: 'Played Lots', status: 'listened' });
		const { category } = getCategoryById(user.id, albums.id);
		addLog(user.id, item.id, { date: '2026-10-01', notes: 'by hand' }, category.statuses);
		rawDb()
			.prepare(
				"INSERT INTO item_logs (item_id, user_id, date, external, source, source_key, created_at) VALUES (?, ?, '2026-10-20', '{\"lastfm\":{\"plays\":9}}', 'lastfm', '1:2026-10-20', ?)"
			)
			.run(item.id, user.id, Date.now());
		const dates = recentActivity(user.id).map((r) => r.date);
		expect(dates).toContain('2026-10-01');
		expect(dates).not.toContain('2026-10-20');
		expect(recentActivity(user.id)[0].category_color).toBe(category.color);
		// The home page shows no pictures there, so none are fetched
		expect(recentActivity(user.id)[0]).not.toHaveProperty('img_kind');
		expect(itemStrip(user.id, 'planned', 1)[0].category_color).toBe(category.color);
	});
});

const TODAY = '2026-10-20';

/** A new person with their own lists; `item` adds something last changed on `changed` */
function person(username: string) {
	const user = db()
		.insert(schema.users)
		.values({ username, displayName: username, passwordHash: 'x' })
		.returning()
		.get();
	const changedOn = (table: string, where: string, day: string, ...ids: number[]) =>
		rawDb()
			.prepare(`UPDATE ${table} SET updated_at = ? WHERE ${where}`)
			.run(new Date(`${day}T12:00:00`).getTime(), ...ids);
	return {
		user,
		changedOn,
		item(categoryId: number, title: string, status: string, changed = TODAY) {
			const it = createItem(user.id, { categoryId, title, status });
			changedOn('items', 'id = ?', changed, it.id);
			return it;
		},
		row: () => upNext(user.id, TODAY),
		titles: () => upNext(user.id, TODAY).map((r) => r.title),
		save(categoryId: number, change: Partial<Parameters<typeof updateCategory>[2]>) {
			const { category } = getCategoryById(user.id, categoryId);
			updateCategory(user.id, categoryId, { ...category, ...change });
		}
	};
}

describe('started items in Up next', () => {
	it('puts at most 8 started first, most recently used first, then planned', () => {
		const p = person('reader');
		const books = createCategoryFromTemplate(p.user.id, 'books');
		for (let d = 1; d <= 10; d++)
			p.item(books.id, `Book ${d}`, 'reading', `2026-10-${String(d).padStart(2, '0')}`);
		p.item(books.id, 'Wish', 'want-to-read');
		expect(p.titles()).toEqual([...[10, 9, 8, 7, 6, 5, 4, 3].map((d) => `Book ${d}`), 'Wish']);
		const [first] = p.row();
		expect([first.ago, first.line]).toEqual(['1 week ago', 'Reading']);
		expect([first.kind, first.next, first.category_color]).toEqual([null, null, books.color]);
		expect(p.row().at(-1)!.category_color).toBe(books.color);
		expect(p.row().at(-1)!.ago).toBeUndefined();
	});

	it('goes by the newest log or dated episode, not one dated ahead, and drops after 6 months', () => {
		const p = person('logger');
		const books = createCategoryFromTemplate(p.user.id, 'books');
		const old = p.item(books.id, 'Logged', 'reading', '2025-01-01');
		p.item(books.id, 'Six months', 'reading', '2026-04-20');
		p.item(books.id, 'Too old', 'reading', '2026-04-19');
		const log = rawDb().prepare(
			'INSERT INTO item_logs (item_id, user_id, date, created_at) VALUES (?, ?, ?, 0)'
		);
		log.run(old.id, p.user.id, '2026-10-19');
		log.run(old.id, p.user.id, '2027-01-01');
		expect(p.titles()).toEqual(['Logged', 'Six months']);
		expect(p.row()[0].ago).toBe('Yesterday');
		rawDb()
			.prepare(
				"INSERT INTO episode_watches (user_id, item_id, season, episode, watched_at, created_at) VALUES (?, ?, 1, 1, '2026-10-20', 0)"
			)
			.run(p.user.id, old.id);
		expect(p.row()[0].ago).toBe('Today');
	});

	it('leaves out Owned and Sealed unless the list says otherwise, and respects the list being off', () => {
		const p = person('collector');
		const whiskey = createCategoryFromTemplate(p.user.id, 'whiskey');
		const books = createCategoryFromTemplate(p.user.id, 'books');
		p.item(whiskey.id, 'Sealed bottle', 'sealed');
		p.item(books.id, 'Novel', 'reading', '2026-10-01');
		expect(p.titles()).toEqual(['Novel']);

		const set = (categoryId: number, key: string, started: boolean) =>
			p.save(categoryId, {
				statuses: getCategoryById(p.user.id, categoryId).category.statuses.map((s) =>
					s.key === key ? { ...s, started } : s
				)
			});
		set(whiskey.id, 'sealed', true);
		set(books.id, 'reading', false);
		expect(p.titles()).toEqual(['Sealed bottle']);
		p.save(whiskey.id, { showUpNext: false });
		expect(p.titles()).toEqual([]);
	});

	it('leaves out Paused and Dropped, even on a list saved with Paused as started', () => {
		const p = person('pauser');
		const tv = createCategoryFromTemplate(p.user.id, 'tv-shows');
		p.item(tv.id, 'On now', 'watching');
		p.item(tv.id, 'Set aside', 'paused');
		p.item(tv.id, 'Gave up', 'dropped');
		expect(p.titles()).toEqual(['On now']);
		p.save(tv.id, {
			statuses: tv.statuses.map((s) => (s.key === 'paused' ? { ...s, started: true } : s))
		});
		expect(p.titles()).toEqual(['On now']);
	});

	it('uses a shared list viewer’s own status, logs and choice', () => {
		const owner = person('owner');
		const viewer = person('viewer');
		const books = createCategoryFromTemplate(owner.user.id, 'books');
		const theirs = owner.item(books.id, 'Owner reads', 'reading');
		const both = owner.item(books.id, 'Viewer reads', 'want-to-read');
		saveShares(owner.user.id, books.id, [{ userId: viewer.user.id, role: 'view' }]);
		setProgress(viewer.user.id, both, { status: 'reading' });
		viewer.changedOn('item_progress', 'item_id = ?', '2025-01-01', both.id);
		expect(viewer.titles()).toEqual([]);
		const log = rawDb().prepare(
			'INSERT INTO item_logs (item_id, user_id, date, created_at) VALUES (?, ?, ?, 0)'
		);
		log.run(both.id, owner.user.id, '2026-10-20');
		log.run(both.id, viewer.user.id, '2026-10-17');
		expect(viewer.row().map((r) => [r.title, r.ago])).toEqual([['Viewer reads', '3 days ago']]);
		expect([viewer.row()[0].category_color, viewer.row()[0].kind]).toEqual([books.color, null]);
		// The owner's own progress and source stay out of the card
		for (const key of ['custom', 'owner_id', 'provider', 'provider_id'])
			expect(viewer.row()[0]).not.toHaveProperty(key);
		expect(owner.titles()).toEqual([theirs.title, both.title]);
		setMyListSettings(viewer.user.id, books.id, { showUpNext: false });
		expect(viewer.titles()).toEqual([]);
	});

	it('says which episode is next from saved answers, without asking TMDB', () => {
		const fetch = vi.fn(() => {
			throw new Error('asked TMDB');
		});
		vi.stubGlobal('fetch', fetch);
		const p = person('viewer2');
		const tv = createCategoryFromTemplate(p.user.id, 'tv-shows');
		const show = (title: string, tmdbId: string, seen: number[], status = 'watching') => {
			const it = createItem(p.user.id, {
				categoryId: tv.id,
				title,
				status,
				provider: 'tmdb',
				providerKind: 'tv',
				providerId: tmdbId
			});
			for (const e of seen)
				rawDb()
					.prepare(
						'INSERT INTO episode_watches (user_id, item_id, season, episode, created_at) VALUES (?, ?, 1, ?, 0)'
					)
					.run(p.user.id, it.id, e);
			p.changedOn('items', 'id = ?', TODAY, it.id);
			return it;
		};
		const save = (key: string, value: unknown) =>
			rawDb()
				.prepare('INSERT OR REPLACE INTO provider_cache (key, value, expires_at) VALUES (?, ?, 0)')
				.run(key, JSON.stringify(value));
		for (const id of ['1', '2', '3']) {
			save(`tmdb:tv-air:${id}`, {
				status: 'Returning Series',
				seasons: [{ season_number: 1, episode_count: 3, air_date: '2026-10-01' }]
			});
			save(`tmdb:tv-season:${id}:1`, {
				episodes: [
					{ episode_number: 1, air_date: '2026-10-01' },
					{ episode_number: 2, air_date: '2026-10-08' },
					{ episode_number: 3, air_date: '2026-10-27' }
				]
			});
		}
		show('Behind', '1', [1], 'watching');
		show('Caught up', '2', [1, 2]);
		const fresh = show('New since saved', '3', [1, 2]);
		rawDb()
			.prepare(
				"INSERT INTO releases (user_id, item_id, kind, date, season, episode) VALUES (?, ?, 'episode', '2026-10-15', 1, 3)"
			)
			.run(p.user.id, fresh.id);
		show('Never looked up', '4', []);
		expect(Object.fromEntries(p.row().map((r) => [r.title, r.line]))).toEqual({
			Behind: 'S1 E2 next',
			'New since saved': 'S1 E3 next',
			'Never looked up': 'Watching'
		});
		// What a check-in would be for
		expect(Object.fromEntries(p.row().map((r) => [r.title, [r.kind, r.next]]))).toEqual({
			Behind: ['episode', { season: 1, episode: 2 }],
			'New since saved': ['episode', { season: 1, episode: 3 }],
			'Never looked up': ['episode', null]
		});
		expect(p.row().map((r) => r.category_color)).toEqual(Array(3).fill(tv.color));
		expect(fetch).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
	});

	it('keeps the started choice through a save, and drops it outside Active', () => {
		expect(
			uniqueStatusKeys([
				{ key: 'owned', label: 'Owned', group: 'active', started: true },
				{ key: 'reading', label: 'Reading', group: 'active', started: false },
				{ key: 'read', label: 'Read', group: 'done', started: true },
				{ label: 'On loan', group: 'active' }
			])
		).toEqual([
			{ key: 'owned', label: 'Owned', group: 'active', started: true },
			{ key: 'reading', label: 'Reading', group: 'active', started: false },
			{ key: 'read', label: 'Read', group: 'done' },
			{ key: 'on-loan', label: 'On loan', group: 'active' }
		]);
		expect(countsAsStarted({ label: 'Owned', group: 'active' })).toBe(false);
		expect(countsAsStarted({ key: 'playing', label: 'Playing', group: 'active' })).toBe(true);
		expect(countsAsStarted({ key: 'x', label: 'X', group: 'planned', started: true })).toBe(false);
	});
});
