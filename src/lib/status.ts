import { slugify } from './fields';
import type { StatusDef } from './types';

/** Active statuses that mean having something rather than doing it (the templates' keys) */
const HAVING = new Set(['owned', 'own', 'sealed', 'open', 'acquaintance']);

/**
 * Whether items with this status are started, and so show in Up next. Only Active statuses can be.
 * The list's own choice wins; lists saved without one (and new statuses, not yet keyed) go by the key.
 */
export function countsAsStarted(status: { key?: string; label: string; group: string; started?: boolean }) {
	return status.group === 'active' && (status.started ?? !HAVING.has(status.key || slugify(status.label)));
}

/**
 * Statuses in the "done" group (Completed, Tasted, Seen, Played…) mean it already happened,
 * so adding something with one of them also records *when* as its first log.
 */
export function isFinished(statuses: StatusDef[], key: string | null | undefined) {
	return statuses.find((s) => s.key === key)?.group === 'done';
}
