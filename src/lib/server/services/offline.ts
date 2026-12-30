import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { rawDb } from '../db';
import { parseCustomFields } from '$lib/fields';
import { isIsoDate } from '$lib/journal';
import { parseLogForm } from '../forms';
import { ME, SEES_LIST, SHARE_JOIN } from './access';
import { getCategoryById, listCategories } from './categories';
import { addLog, createItem, getItem } from './items';
import { PRIVATE_LOG_KEYS } from './price';

/*
 * Logging while offline. The phone keeps a short list of item titles (the "catalog") so it can find
 * an item without the server, and holds new logs until it is online again. Logs then arrive here and
 * are saved by the same code as a log made on the item's page: same access rules, same rating
 * handling, planned items move to done, last-logged date kept.
 */

/** The most items sent to a phone: the ones changed most recently come first */
export const CATALOG_LIMIT = 5000;

/** Titles of the items in every list the person can log in (their own and shared with them), plus those lists */
export function offlineCatalog(userId: number) {
	const rows = rawDb()
		.prepare(
			`SELECT i.id, i.title, c.id AS listId, c.name AS listName, u.display_name AS ownerName,
				c.user_id = me.id AS mine
			 FROM ${ME} CROSS JOIN categories c ${SHARE_JOIN}
			 JOIN users u ON u.id = c.user_id
			 JOIN items i ON i.category_id = c.id
			 WHERE ${SEES_LIST}
			 ORDER BY i.updated_at DESC, i.id DESC LIMIT ?`
		)
		.all(userId, CATALOG_LIMIT + 1) as {
		id: number;
		title: string;
		listId: number;
		listName: string;
		ownerName: string;
		mine: number;
	}[];
	const truncated = rows.length > CATALOG_LIMIT;
	// A shared list is named after its owner too: two people can each have a "Whiskey" list
	const name = (listName: string, owner: string, mine: number) =>
		mine ? listName : `${listName} (${owner}'s)`;
	return {
		userId,
		truncated,
		items: rows.slice(0, CATALOG_LIMIT).map((r) => ({
			id: r.id,
			title: r.title,
			listId: r.listId,
			listName: name(r.listName, r.ownerName, r.mine)
		})),
		lists: listCategories(userId).map((c) => ({
			id: c.id,
			name: c.ownerName ? `${c.name} (${c.ownerName}'s)` : c.name,
			canAdd: c.access !== 'view'
		}))
	};
}

const whole = z.number().int().positive();

/** The list's own log fields, by form name. Anything outside the limits is left out, not refused. */
const customFields = z
	.record(z.string().regex(/^lf_[\w-]{1,80}$/), z.array(z.string().max(20000)).max(200))
	.refine((c) => Object.keys(c).length <= 200)
	.optional()
	.catch(undefined);

/** A log from the phone: for an existing item, or for something new to be created in a list */
export const offlineLogSchema = z
	.object({
		id: z
			.string()
			.min(8)
			.max(64)
			.regex(/^[\w-]+$/),
		/** Who the phone says it is for: refused if someone else is signed in */
		userId: whole.optional(),
		itemId: whole.optional(),
		newItem: z.object({ title: z.string().trim().min(1).max(300), categoryId: whole }).optional(),
		date: z.string().refine(isIsoDate),
		rating: z.number().int().min(1).max(10).nullish(),
		notes: z.string().max(20000).nullish(),
		location: z.string().max(300).nullish(),
		/** Only sent by older versions; the price is now one of `custom` */
		price: z.number().finite().nullish(),
		custom: customFields
	})
	.refine((e) => (e.itemId === undefined) !== (e.newItem === undefined));

export type OfflineLog = z.infer<typeof offlineLogSchema>;

/** The log this person already has from a phone entry with this id, if any */
export function logFromPhone(userId: number, offlineId: string) {
	return rawDb()
		.prepare(
			`SELECT id, item_id AS itemId FROM item_logs
			 WHERE user_id = ? AND json_extract(external, '$.offlineId') = ? LIMIT 1`
		)
		.get(userId, offlineId) as { id: number; itemId: number } | undefined;
}

/**
 * Saves one log from the phone. Sending the same entry again does nothing (it is found by the id the
 * phone made). HTTP errors: 400 not valid, 403 not allowed (a list shared only to view can't get new
 * items), 404 the item or list is gone or isn't theirs to see, 409 the phone's entry is someone else's.
 */
export function saveOfflineLog(userId: number, body: unknown) {
	const parsed = offlineLogSchema.safeParse(body);
	if (!parsed.success) error(400, "That log isn't valid.");
	const entry = parsed.data;
	if (entry.userId !== undefined && entry.userId !== userId) {
		error(409, 'This log was saved by someone else.');
	}

	const earlier = logFromPhone(userId, entry.id);
	if (earlier) return { status: 'duplicate' as const, itemId: earlier.itemId, logId: earlier.id };

	// Work out which list the log goes in, and check it is valid, before anything is created.
	// 404 if the item or list isn't theirs; for something new, 403 if the list is shared with them only to view
	let item = entry.itemId === undefined ? null : getItem(userId, entry.itemId);
	const { category, logFields } = item
		? getCategoryById(userId, item.categoryId)
		: getCategoryById(userId, entry.newItem!.categoryId, 'edit');
	const form = new FormData();
	form.set('log_date', entry.date);
	if (entry.rating) form.set('log_rating', String(entry.rating));
	if (entry.notes) form.set('log_notes', entry.notes);
	if (entry.location) form.set('log_location', entry.location);
	for (const [name, values] of Object.entries(entry.custom ?? {})) {
		for (const value of values) form.append(name, value);
	}
	// Logs queued by an older version carry the price on its own: it goes in the list's price field
	const priceField = PRIVATE_LOG_KEYS.map((key) =>
		logFields.find((f) => f.key === key && f.type === 'number')
	).find((f) => f !== undefined);
	if (priceField && entry.price !== null && entry.price !== undefined && !form.get(`lf_${priceField.key}`)) {
		form.set(`lf_${priceField.key}`, String(entry.price));
	}
	// A field may have changed since the phone saved this: losing that one beats losing the whole log
	const fits = logFields.filter((def) => !parseCustomFields([def], form, 'lf_').error);
	const log = parseLogForm(form, category, fits);
	if (!log.ok) error(400, log.error);

	if (!item) {
		// The same new thing logged twice while offline is one item
		const title = entry.newItem!.title;
		const known = rawDb()
			.prepare('SELECT id FROM items WHERE category_id = ? AND title = ? COLLATE NOCASE LIMIT 1')
			.get(category.id, title) as { id: number } | undefined;
		item = known ? getItem(userId, known.id) : createItem(userId, { categoryId: category.id, title });
	}
	const saved = addLog(
		userId,
		item.id,
		{ ...log.data, external: { offlineId: entry.id } },
		category.statuses
	);
	return { status: 'saved' as const, itemId: item.id, logId: saved.id };
}

const OFFLINE_ID = /^[\w-]{8,64}$/;

/** The id the phone made for an online log that may have to be sent again (see the item page's addLog) */
export function offlineIdFrom(value: FormDataEntryValue | null) {
	const s = typeof value === 'string' ? value : '';
	return OFFLINE_ID.test(s) ? s : null;
}
