import { backUpBefore } from '../backup';
import { rawDb } from '../db';
import { parseKinds } from '../json';
import { reindexItem } from '../search/local';
import { addFieldDefinition, getFields } from './categories';
import { PRICE_FIELD, PRICE_KEY, PRICE_KEY_SPARE, PRIVATE_KEYS_SQL } from './price';

/*
 * One-time move of "Price paid" from a box every log had to a log field of the list.
 *
 *  - Every list gets the field, after its other log fields, except movie and TV lists. Those get it
 *    too when any of their logs has a price, so that no saved price disappears.
 *  - Each log's price goes into its fields under that key, and the old column is emptied. A log that
 *    already says something else under the key, or whose stored fields can't be read, is left as it is.
 *
 * It runs once (a flag in app_settings), after copying the database to
 * tracker-before-price-field-YYYYMMDD.db in the backups folder.
 */

export const PRICE_MIGRATION_FLAG = 'price_as_log_field_v1';

export interface PriceMigrationResult {
	ran: boolean;
	/** Lists given a Price paid field */
	fieldsAdded: number;
	/** Logs whose price is now in that field */
	moved: number;
	/** Logs left as they were, price and all */
	skipped: number;
	backup: string | null;
}

/** The key the list's price goes under: its own number field if it has one, else one to add */
function priceKey(categoryId: number): { key: string; add: boolean } | null {
	const logFields = getFields(categoryId).filter((f) => f.scope === 'log');
	for (const key of [PRICE_KEY, PRICE_KEY_SPARE]) {
		const taken = logFields.find((f) => f.key === key);
		if (!taken) return { key, add: true };
		if (taken.type === 'number') return { key, add: false };
	}
	return null;
}

/** A log's stored fields, or null when they aren't something a price can be added to */
function readFields(raw: string | null): Record<string, unknown> | null {
	if (!raw?.trim()) return {};
	try {
		const v: unknown = JSON.parse(raw);
		return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

const blank = (v: unknown) =>
	v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);

/**
 * Runs the move if it hasn't run. Safe to call on every start: when the flag is set it does nothing.
 * If the backup can't be written it throws without changing anything (it tries again next start).
 */
export function migratePriceToField(now = new Date()): PriceMigrationResult {
	const sqlite = rawDb();
	const result: PriceMigrationResult = { ran: false, fieldsAdded: 0, moved: 0, skipped: 0, backup: null };
	if (sqlite.prepare('SELECT 1 FROM app_settings WHERE key = ?').get(PRICE_MIGRATION_FLAG)) return result;
	result.backup = backUpBefore('price-field', now);

	const reindex: number[] = [];
	sqlite.transaction(() => {
		// Items whose logs already had a field under these keys: search no longer holds those
		const indexed = sqlite
			.prepare(
				`SELECT DISTINCT l.item_id AS id FROM item_logs l,
					json_each(IIF(json_valid(l.custom), l.custom, '{}')) j WHERE j.key IN (${PRIVATE_KEYS_SQL})`
			)
			.all() as { id: number }[];
		reindex.push(...indexed.map((r) => r.id));

		const lists = sqlite
			.prepare(
				`SELECT c.id, c.provider_kinds AS kinds, EXISTS (SELECT 1 FROM item_logs l JOIN items i ON i.id = l.item_id
					WHERE i.category_id = c.id AND l.price IS NOT NULL) AS priced
				 FROM categories c ORDER BY c.id`
			)
			.all() as { id: number; kinds: string; priced: number }[];
		const logsOf = sqlite.prepare(
			`SELECT l.id, l.price, l.custom FROM item_logs l JOIN items i ON i.id = l.item_id
			 WHERE i.category_id = ? AND l.price IS NOT NULL`
		);
		const setLog = sqlite.prepare('UPDATE item_logs SET custom = ?, price = NULL WHERE id = ?');

		for (const list of lists) {
			const kinds = parseKinds(list.kinds);
			const screen = kinds.includes('tmdb:movie') || kinds.includes('tmdb:tv');
			if (screen && !list.priced) continue;
			const logs = logsOf.all(list.id) as { id: number; price: number; custom: string | null }[];
			const target = priceKey(list.id);
			if (!target) {
				result.skipped += logs.length;
				continue;
			}
			if (target.add) {
				addFieldDefinition(list.id, { ...PRICE_FIELD, key: target.key });
				result.fieldsAdded++;
			}
			for (const log of logs) {
				const fields = readFields(log.custom);
				if (!fields || !blank(fields[target.key])) {
					result.skipped++;
					continue;
				}
				setLog.run(JSON.stringify({ ...fields, [target.key]: log.price }), log.id);
				result.moved++;
			}
		}

		sqlite
			.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)')
			.run(PRICE_MIGRATION_FLAG, '1', Date.now());
	})();

	for (const id of reindex) reindexItem(id);
	result.ran = true;
	console.log(
		`[migrate] price paid is now a list field: ${result.fieldsAdded} lists given it, ${result.moved} prices moved, ${result.skipped} left on their logs unmoved`
	);
	return result;
}
