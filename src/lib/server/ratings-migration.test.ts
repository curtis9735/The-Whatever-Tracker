import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-ratings-mig-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const { cfg } = await import('./config');
const categories = await import('./services/categories');
const items = await import('./services/items');
const { saveShares } = await import('./services/access');
const { MIGRATED_MARK, RATINGS_MIGRATION_FLAG, migrateRatingsToLogs } =
	await import('./services/ratings-migration');
const { searchLocal } = await import('./search/local');

let n = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

// The day the items were "added": noon local time, so the migration's log date is the same day anywhere
const ADDED = new Date(2024, 4, 6, 12).getTime();

function setup() {
	const owner = person('Daniel');
	const erin = person('Erin');
	const list = categories.createCategoryFromTemplate(owner.id, 'movies');
	saveShares(owner.id, list.id, [{ userId: erin.id, role: 'edit' }]);
	/** An item the way the old model left it: a rating and notes straight on the item row */
	const item = (title: string, old: { notes?: string | null; rating?: number | null } = {}) => {
		const it = items.createItem(owner.id, { categoryId: list.id, title });
		rawDb()
			.prepare('UPDATE items SET notes = ?, rating = ?, created_at = ? WHERE id = ?')
			.run(old.notes ?? null, old.rating ?? null, ADDED, it.id);
		return it;
	};
	return { owner, erin, list, item };
}

/** A log written straight to the table, so nothing recomputes (the way old data looks) */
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

/** Someone else's old overall rating and notes (in item_progress) */
function oldProgress(itemId: number, userId: number, old: { notes?: string | null; rating?: number | null }) {
	rawDb()
		.prepare('INSERT INTO item_progress (item_id, user_id, notes, rating, updated_at) VALUES (?, ?, ?, ?, ?)')
		.run(itemId, userId, old.notes ?? null, old.rating ?? null, ADDED);
}

const logsOf = (itemId: number, userId: number) =>
	rawDb()
		.prepare('SELECT * FROM item_logs WHERE item_id = ? AND user_id = ? ORDER BY date, id')
		.all(itemId, userId) as {
		id: number;
		date: string;
		notes: string | null;
		rating: number | null;
		source: string | null;
		external: string | null;
	}[];
const itemRow = (id: number) =>
	rawDb().prepare('SELECT notes, rating FROM items WHERE id = ?').get(id) as {
		notes: string | null;
		rating: number | null;
	};
const progressRow = (itemId: number, userId: number) =>
	rawDb()
		.prepare('SELECT notes, rating FROM item_progress WHERE item_id = ? AND user_id = ?')
		.get(itemId, userId) as { notes: string | null; rating: number | null } | undefined;

/** Lets the migration run again (each test seeds its own old-style data) */
const reset = () => rawDb().prepare('DELETE FROM app_settings WHERE key = ?').run(RATINGS_MIGRATION_FLAG);

describe('ratings and notes onto logs', () => {
	it('puts notes on the most recent log, below what it says, and not twice', () => {
		reset();
		const h = setup();
		const plain = h.item('Plain', { notes: 'My thoughts' });
		log(h.owner.id, plain.id, '2024-01-01', { notes: 'older' });
		const latestPlain = log(h.owner.id, plain.id, '2024-02-02');
		const said = h.item('Said', { notes: 'Great film' });
		const latestSaid = log(h.owner.id, said.id, '2024-03-03', { notes: 'Great film, saw it twice' });
		const below = h.item('Below', { notes: 'And more' });
		const latestBelow = log(h.owner.id, below.id, '2024-03-03', { notes: 'First line' });

		const r = migrateRatingsToLogs();
		expect(r).toMatchObject({ ran: true, notesMoved: 2, ratingsMoved: 0, logsCreated: 0 });

		const text = (id: number) =>
			(rawDb().prepare('SELECT notes FROM item_logs WHERE id = ?').get(id) as { notes: string }).notes;
		expect(text(latestPlain.id)).toBe('My thoughts');
		expect(text(latestSaid.id)).toBe('Great film, saw it twice'); // already said: unchanged
		expect(text(latestBelow.id)).toBe('First line\n\nAnd more');
		expect(logsOf(plain.id, h.owner.id).map((l) => l.notes)).toEqual(['older', 'My thoughts']);
		// No log was made, and the item's own notes are cleared
		expect(logsOf(plain.id, h.owner.id)).toHaveLength(2);
		expect(itemRow(plain.id).notes).toBeNull();
		expect(itemRow(said.id).notes).toBeNull();
	});

	it('makes one log for notes when there is none: dated the day the item was added, no source, marked', () => {
		reset();
		const h = setup();
		const it = h.item('No logs', { notes: 'Wanted to see this' });
		const r = migrateRatingsToLogs();
		expect(r).toMatchObject({ ran: true, notesMoved: 0, logsCreated: 1 });
		const logs = logsOf(it.id, h.owner.id);
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({
			date: '2024-05-06',
			notes: 'Wanted to see this',
			rating: null,
			source: null
		});
		expect(JSON.parse(logs[0].external!)).toEqual(MIGRATED_MARK);
		// Last logged is worked out for the new log, and the notes are searchable (now as a log's)
		expect(items.getItem(h.owner.id, it.id).lastLoggedAt).toBe('2024-05-06');
		expect(searchLocal(h.owner.id, 'wanted to see').some((x) => x.id === it.id)).toBe(true);
	});

	it('puts a rating on the most recent log without one, when none has a rating', () => {
		reset();
		const h = setup();
		const it = h.item('Rated once', { rating: 80 });
		log(h.owner.id, it.id, '2024-01-01');
		const latest = log(h.owner.id, it.id, '2024-02-02');
		const r = migrateRatingsToLogs();
		expect(r).toMatchObject({ ran: true, ratingsMoved: 1, logsCreated: 0 });
		const logs = logsOf(it.id, h.owner.id);
		expect(logs.map((l) => l.rating)).toEqual([null, 80]);
		expect(logs[1].id).toBe(latest.id);
		expect(itemRow(it.id).rating).toBe(80);
	});

	it('drops the old overall rating when a log already has one, and the average is the logs’', () => {
		reset();
		const h = setup();
		const it = h.item('Already rated', { rating: 20 });
		log(h.owner.id, it.id, '2024-01-01', { rating: 90 });
		log(h.owner.id, it.id, '2024-02-02', { rating: 70 });
		log(h.owner.id, it.id, '2024-03-03');
		migrateRatingsToLogs();
		expect(logsOf(it.id, h.owner.id).map((l) => l.rating)).toEqual([90, 70, null]);
		expect(itemRow(it.id).rating).toBe(80);
	});

	it('makes a log for a rating when there are no logs', () => {
		reset();
		const h = setup();
		const it = h.item('Rated, never logged', { rating: 60 });
		const r = migrateRatingsToLogs();
		expect(r.logsCreated).toBe(1);
		const logs = logsOf(it.id, h.owner.id);
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({ date: '2024-05-06', rating: 60, notes: null, source: null });
		expect(JSON.parse(logs[0].external!)).toEqual(MIGRATED_MARK);
		expect(itemRow(it.id).rating).toBe(60);
	});

	it('a person who needs a new log for both gets one log holding both', () => {
		reset();
		const h = setup();
		const it = h.item('Both', { rating: 100, notes: 'Instant favourite' });
		const r = migrateRatingsToLogs();
		expect(r.logsCreated).toBe(1);
		const logs = logsOf(it.id, h.owner.id);
		expect(logs).toHaveLength(1);
		expect(logs[0]).toMatchObject({ rating: 100, notes: 'Instant favourite', date: '2024-05-06' });
		expect(itemRow(it.id)).toEqual({ notes: null, rating: 100 });
	});

	it('moves a shared-list member’s rating and notes onto their own logs, apart from the owner’s', () => {
		reset();
		const h = setup();
		const it = h.item('Shared', { rating: 90, notes: 'Mine' });
		log(h.owner.id, it.id, '2024-01-01');
		oldProgress(it.id, h.erin.id, { rating: 40, notes: 'Erin thinks otherwise' });
		const withLog = h.item('Erin has a log');
		oldProgress(withLog.id, h.erin.id, { rating: 70, notes: 'Fun' });
		const erinLog = log(h.erin.id, withLog.id, '2024-04-04');

		migrateRatingsToLogs();

		// Owner: onto their existing log
		expect(logsOf(it.id, h.owner.id)).toMatchObject([{ notes: 'Mine', rating: 90 }]);
		expect(itemRow(it.id)).toEqual({ notes: null, rating: 90 });
		// Erin had no logs here: one new log of her own, holding both; her cached rating is its rating
		const erinLogs = logsOf(it.id, h.erin.id);
		expect(erinLogs).toHaveLength(1);
		expect(erinLogs[0]).toMatchObject({ rating: 40, notes: 'Erin thinks otherwise', date: '2024-05-06' });
		expect(progressRow(it.id, h.erin.id)).toEqual({ notes: null, rating: 40 });
		// Erin on the item she had logged: onto that log
		expect(logsOf(withLog.id, h.erin.id)).toMatchObject([{ id: erinLog.id, rating: 70, notes: 'Fun' }]);
		expect(progressRow(withLog.id, h.erin.id)).toEqual({ notes: null, rating: 70 });
		// And nobody got the other's
		expect(logsOf(it.id, h.owner.id)).toHaveLength(1);
	});

	it('runs once: a second run changes nothing, even with old-style data back in place', () => {
		reset();
		const h = setup();
		const it = h.item('Once', { rating: 50, notes: 'First' });
		const first = migrateRatingsToLogs();
		expect(first.ran).toBe(true);
		const snapshot = JSON.stringify([logsOf(it.id, h.owner.id), itemRow(it.id)]);

		const second = migrateRatingsToLogs();
		expect(second).toMatchObject({
			ran: false,
			notesMoved: 0,
			ratingsMoved: 0,
			logsCreated: 0,
			backup: null
		});
		expect(JSON.stringify([logsOf(it.id, h.owner.id), itemRow(it.id)])).toBe(snapshot);

		// Leftover text written back (say, by a restored row) is left alone: the flag says it's done
		rawDb().prepare('UPDATE items SET notes = ? WHERE id = ?').run('Not migrated', it.id);
		migrateRatingsToLogs();
		expect(itemRow(it.id).notes).toBe('Not migrated');
		expect(logsOf(it.id, h.owner.id)).toHaveLength(1);
		expect(
			rawDb().prepare('SELECT value FROM app_settings WHERE key = ?').get(RATINGS_MIGRATION_FLAG)
		).toEqual({ value: '1' });
	});

	it('copies the database first, under a name the daily backups ignore', () => {
		reset();
		const h = setup();
		h.item('Backed up', { notes: 'x' });
		const when = new Date(2025, 0, 9, 10);
		const r = migrateRatingsToLogs(when);
		expect(r.backup).toBe(path.join(cfg().backupsDir, 'tracker-before-ratings-20250109.db'));
		expect(fs.existsSync(r.backup!)).toBe(true);
		expect(fs.statSync(r.backup!).size).toBeGreaterThan(0);
		// The pruner only lists tracker-YYYYMMDD.db, so it never deletes this copy
		expect(path.basename(r.backup!)).not.toMatch(/^tracker-\d{8}\.db$/);
		expect(path.basename(r.backup!)).toMatch(/^tracker-before-ratings-\d{8}\.db$/);
	});

	it('recomputes the stored average for everyone with logs', () => {
		reset();
		const h = setup();
		const it = h.item('Stale', { rating: 10 });
		log(h.owner.id, it.id, '2024-01-01', { rating: 100 });
		log(h.owner.id, it.id, '2024-01-02', { rating: 10 });
		oldProgress(it.id, h.erin.id, { rating: 99 });
		log(h.erin.id, it.id, '2024-01-03', { rating: 30 });
		migrateRatingsToLogs();
		expect(itemRow(it.id).rating).toBe(55);
		expect(progressRow(it.id, h.erin.id)?.rating).toBe(30);
	});
});
