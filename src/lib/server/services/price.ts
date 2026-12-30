/*
 * "Price paid" is an ordinary log field of a list, with one difference: what someone paid is theirs
 * alone. These are the keys it can be stored under, and the only place that says so.
 */

export const PRICE_KEY = 'price_paid';
/** Used instead when a list already had some other log field under PRICE_KEY */
export const PRICE_KEY_SPARE = 'price_paid_log';

/** Log field keys that nobody but the log's writer (and their own share link) is shown */
export const PRIVATE_LOG_KEYS: readonly string[] = [PRICE_KEY, PRICE_KEY_SPARE];

export const PRICE_FIELD = { key: PRICE_KEY, label: 'Price paid', type: 'number', scope: 'log' } as const;

/** Someone's log fields as another person may have them */
export function withoutPrivate(custom: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(custom).filter(([k]) => !PRIVATE_LOG_KEYS.includes(k)));
}

/** The private keys as a SQL list, for queries on a log's stored fields */
export const PRIVATE_KEYS_SQL = PRIVATE_LOG_KEYS.map((k) => `'${k}'`).join(', ');
