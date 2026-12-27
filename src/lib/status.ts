import { slugify } from './fields';
import type { StatusDef } from './types';

/** Active statuses that mean having something rather than doing it (the templates' keys) */
const HAVING = new Set(['owned', 'own', 'sealed', 'open', 'acquaintance']);

/** Set aside for now: never in Up next, whatever a list has saved */
const SET_ASIDE = new Set(['paused', 'dropped']);

/** Whether items with this status could be started: an Active status that isn't Paused (or Dropped) */
export function canCountAsStarted(status: { label: string; group: string }) {
	return status.group === 'active' && !SET_ASIDE.has(slugify(status.label));
}

/**
 * Whether items with this status are started, and so show in Up next.
 * The list's own choice wins; lists saved without one (and new statuses, not yet keyed) go by the key.
 */
export function countsAsStarted(status: { key?: string; label: string; group: string; started?: boolean }) {
	return canCountAsStarted(status) && (status.started ?? !HAVING.has(status.key || slugify(status.label)));
}

/**
 * Statuses in the "done" group (Completed, Tasted, Seen, Played…) mean it already happened,
 * so adding something with one of them also records *when* as its first log.
 */
export function isFinished(statuses: StatusDef[], key: string | null | undefined) {
	return statuses.find((s) => s.key === key)?.group === 'done';
}
