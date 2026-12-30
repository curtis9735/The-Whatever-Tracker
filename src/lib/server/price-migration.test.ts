import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-price-mig-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, rawDb, schema } = await import('./db');
const { cfg } = await import('./config');
const categories = await import('./services/categories');
const items = await import('./services/items');
const { PRICE_MIGRATION_FLAG, migratePriceToField } = await import('./services/price-migration');
const { searchLocal } = await import('./search/local');

let n = 0;
function person(name: string) {
	return db()
		.insert(schema.users)
		.values({ username: `${name.toLowerCase()}${++n}`, displayName: name, passwordHash: 'x' })
		.returning()
		.get();
}

/** A list as it was before the move: from a template, without the Price paid field it has today */
function oldList(userId: number, template: string) {
	const list = categories.createCategoryFromTemplate(userId, template);
	rawDb().prepare("DELETE FROM field_definitions WHERE category_id = ? AND key = 'price_paid'").run(list.id);
	const item = items.createItem(userId, { categoryId: list.id, title: `Thing ${++n}` });
	return { list, item };
}

/** A log written the old way: the price in its own column, and `custom` as the raw text given */
function log(userId: number, itemId: number, price: number | null, custom = '{}') {
	return Number(
		rawDb()
			.prepare(
				`INSERT INTO item_logs (item_id, user_id, date, price, custom, created_at)
				 VALUES (?, ?, '2026-10-01', ?, ?, 0)`
			)
			.run(itemId, userId, price, custom).lastInsertRowid
	);
}

const row = (id: number) =>
	rawDb().prepare('SELECT price, custom FROM item_logs WHERE id = ?').get(id) as {
		price: number | null;
		custom: string;
	};
const logFields = (listId: number) => categories.getFields(listId).filter((f) => f.scope === 'log');
const keys = (listId: number) => logFields(listId).map((f) => f.key);

/** Lets the move run again (each test seeds its own old-style data) */
const reset = () => rawDb().prepare('DELETE FROM app_settings WHERE key = ?').run(PRICE_MIGRATION_FLAG);
const flag = () => rawDb().prepare('SELECT value FROM app_settings WHERE key = ?').get(PRICE_MIGRATION_FLAG);

describe('price paid into a list field', () => {
	// First, while there are no items
	it('needs no backup on a new install', () => {
		reset();
		expect(migratePriceToField()).toMatchObject({ ran: true, backup: null, moved: 0 });
		expect(flag()).toEqual({ value: '1' });
	});

	it('changes nothing when the backup cannot be written', () => {
		reset();
		const u = person('Daniel');
		const { list, item } = oldList(u.id, 'whiskey');
		const id = log(u.id, item.id, 40);
		const dir = cfg().backupsDir;
		fs.rmSync(dir, { recursive: true, force: true });
		fs.writeFileSync(dir, 'in the way');
		expect(() => migratePriceToField()).toThrow();
		expect(row(id)).toEqual({ price: 40, custom: '{}' });
		expect(keys(list.id)).not.toContain('price_paid');
		expect(flag()).toBeUndefined();
		fs.rmSync(dir);
	});

	it('copies the database first, under a name the daily backups ignore', () => {
		reset();
		const r = migratePriceToField(new Date(2025, 0, 9, 10));
		expect(r.backup).toBe(path.join(cfg().backupsDir, 'tracker-before-price-field-20250109.db'));
		expect(fs.statSync(r.backup!).size).toBeGreaterThan(0);
		expect(path.basename(r.backup!)).not.toMatch(/^tracker-\d{8}\.db$/);
	});

	it('gives the field to every list but movie and TV ones without prices', () => {
		reset();
		const u = person('Daniel');
		const other = person('Erin');
		const movies = oldList(u.id, 'movies');
		const unpriced = log(u.id, movies.item.id, null);
		const tv = oldList(u.id, 'tv-shows');
		const pricedMovies = oldList(u.id, 'movies');
		// Someone else's price on the list counts too
		const ticket = log(other.id, pricedMovies.item.id, 12.5, '{"where_watched":"Odeon"}');
		const whiskey = oldList(u.id, 'whiskey');
		const theirs = oldList(other.id, 'books');

		const r = migratePriceToField();
		expect(r.ran).toBe(true);
		expect(keys(movies.list.id)).toEqual(['where_watched']);
		expect(keys(tv.list.id)).toEqual([]);
		expect(keys(pricedMovies.list.id)).toEqual(['where_watched', 'price_paid']);
		expect(keys(whiskey.list.id)).toEqual(['nose', 'palate', 'finish', 'price_paid']);
		expect(keys(theirs.list.id)).toEqual(['price_paid']);
		expect(logFields(whiskey.list.id).at(-1)).toMatchObject({ label: 'Price paid', type: 'number' });
		expect(row(ticket)).toEqual({ price: null, custom: '{"where_watched":"Odeon","price_paid":12.5}' });
		expect(row(unpriced)).toEqual({ price: null, custom: '{}' });
	});

	it('moves a price of 0, keeps what a log already says and leaves unreadable fields alone', () => {
		reset();
		const u = person('Daniel');
		const { item } = oldList(u.id, 'whiskey');
		const free = log(u.id, item.id, 0, '');
		const blank = log(u.id, item.id, 8, '{"price_paid":""}');
		const said = log(u.id, item.id, 9, '{"price_paid":11}');
		const broken = log(u.id, item.id, 10, '{"nose":"Pea');
		const list = log(u.id, item.id, 7, '["x"]');
		const r = migratePriceToField();
		expect(r).toMatchObject({ moved: 2, skipped: 3 });
		expect(row(free)).toEqual({ price: null, custom: '{"price_paid":0}' });
		expect(row(blank)).toEqual({ price: null, custom: '{"price_paid":8}' });
		expect(row(said)).toEqual({ price: 9, custom: '{"price_paid":11}' });
		expect(row(broken)).toEqual({ price: 10, custom: '{"nose":"Pea' });
		expect(row(list)).toEqual({ price: 7, custom: '["x"]' });
		rawDb().prepare('DELETE FROM item_logs WHERE id IN (?, ?)').run(broken, list);
	});

	it("uses the list's own number field, and steps aside for one of another type", () => {
		reset();
		const u = person('Daniel');
		const own = oldList(u.id, 'whiskey');
		categories.addFieldDefinition(own.list.id, {
			label: 'Cost',
			type: 'number',
			scope: 'log',
			key: 'price_paid'
		});
		const a = log(u.id, own.item.id, 5);
		const clash = oldList(u.id, 'whiskey');
		categories.addFieldDefinition(clash.list.id, {
			label: 'Price paid',
			type: 'text',
			scope: 'log',
			key: 'price_paid'
		});
		const b = log(u.id, clash.item.id, 6, '{"price_paid":"a tenner"}');

		migratePriceToField();
		expect(keys(own.list.id).filter((k) => k.startsWith('price'))).toEqual(['price_paid']);
		expect(row(a)).toEqual({ price: null, custom: '{"price_paid":5}' });
		expect(keys(clash.list.id).filter((k) => k.startsWith('price'))).toEqual([
			'price_paid',
			'price_paid_log'
		]);
		expect(row(b)).toEqual({ price: null, custom: '{"price_paid":"a tenner","price_paid_log":6}' });
	});

	it('runs once, and takes prices that were searchable out of the search', () => {
		reset();
		const u = person('Daniel');
		const { list, item } = oldList(u.id, 'whiskey');
		categories.addFieldDefinition(list.id, { label: 'Price paid', type: 'number', scope: 'log' });
		log(u.id, item.id, null, '{"price_paid":31337}');
		// As the search held it before prices were left out
		rawDb().prepare("UPDATE items_fts SET body = '31337' WHERE rowid = ?").run(item.id);
		expect(searchLocal(u.id, '31337')).toHaveLength(1);

		migratePriceToField();
		expect(searchLocal(u.id, '31337')).toHaveLength(0);
		const late = log(u.id, item.id, 3);
		expect(migratePriceToField()).toMatchObject({ ran: false, moved: 0, backup: null });
		expect(row(late)).toEqual({ price: 3, custom: '{}' });
	});
});
