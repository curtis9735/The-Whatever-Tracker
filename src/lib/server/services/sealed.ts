/*
 * "Sealed scores": a shared list can hide what someone else thought of an item (their rating, log
 * notes, custom log fields, log photos, status and favorite) until the viewer has rated it too, or
 * asked to see it without rating. The rule is here and nowhere else.
 *
 * These are SQL building blocks: the query needs `me` (see access.ts) and the items table as `i`.
 */

import { PRIVATE_KEYS_SQL } from './price';

/** Someone's rating of item `i` (the owner's is on the item, everyone else's in item_progress) */
const ratingOf = (who: string) =>
	`IIF(${who} = i.user_id, i.rating, (SELECT sp.rating FROM item_progress sp WHERE sp.item_id = i.id AND sp.user_id = ${who}))`;

/** Log `l` has a price on it (price.ts) */
export const logHasPrice = (l: string) =>
	`EXISTS (SELECT 1 FROM json_each(IIF(json_valid(${l}.custom), ${l}.custom, '{}')) pj
		WHERE pj.key IN (${PRIVATE_KEYS_SQL}) AND pj.type != 'null' AND pj.value IS NOT '')`;

/** Log `l` has notes, a filled custom field or a photo. A price alone isn't writing: it is never shown. */
export const logHasWriting = (l: string) =>
	`(COALESCE(TRIM(${l}.notes), '') != ''
		OR EXISTS (SELECT 1 FROM json_each(IIF(json_valid(${l}.custom), ${l}.custom, '{}')) sj
			WHERE sj.key NOT IN (${PRIVATE_KEYS_SQL}) AND sj.type != 'null' AND sj.value IS NOT '' AND NOT (sj.type = 'array' AND sj.value = '[]'))
		OR EXISTS (SELECT 1 FROM images sm WHERE sm.log_id = ${l}.id))`;

/** Log `l` has something that sealing hides: a rating or writing */
export const logHasSecret = (l: string) => `(${l}.rating IS NOT NULL OR ${logHasWriting(l)})`;

/**
 * Item `i` is still closed to me: its list seals scores, I haven't rated it and I haven't asked to
 * see it without rating
 */
export const CLOSED_TO_ME = `(EXISTS (SELECT 1 FROM categories sc WHERE sc.id = i.category_id AND sc.sealed_scores = 1)
	AND ${ratingOf('me.id')} IS NULL
	AND NOT EXISTS (SELECT 1 FROM item_unseals su WHERE su.item_id = i.id AND su.user_id = me.id))`;

/** What `who` thought of item `i` is sealed from me (never for someone with nothing to seal) */
export const sealedFromMe = (who: string) =>
	`(${who} != me.id AND ${CLOSED_TO_ME} AND (${ratingOf(who)} IS NOT NULL
		OR EXISTS (SELECT 1 FROM item_logs sl WHERE sl.item_id = i.id AND sl.user_id = ${who} AND ${logHasSecret('sl')})))`;
