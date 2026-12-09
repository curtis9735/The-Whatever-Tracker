import { rawDb } from '../../db';
import { every } from '../../scheduler';
import { newRunCache } from '../lastfm/shared';
import { runListenbrainzPage } from './sync';

// --- In the background ---------------------------------------------------------------------------
// Needs no API key: public listens are open. Runs apart from last.fm's scheduler, so neither depends
// on the other.

const TICK_FIRST_MS = 35_000;
const TICK_EVERY_MS = 60_000;
const TICK_BUDGET_MS = 50_000;

let stop: (() => void) | null = null;
let busy = false;
let again = false;

/** Accounts whose turn it is: an import that can continue, or a sync that is due */
function dueAccounts(now: number): number[] {
	return (
		rawDb()
			.prepare(
				`SELECT user_id AS id FROM listenbrainz_accounts
				 WHERE next_sync_at <= ? AND (error_code IS NULL OR error_code != 'notfound')
				 ORDER BY next_sync_at, user_id`
			)
			.all(now) as { id: number }[]
	).map((r) => r.id);
}

/** True while some account still has a read that can make progress now */
export function listenbrainzWorkPending(now: number) {
	return !!rawDb()
		.prepare(
			`SELECT 1 FROM listenbrainz_accounts WHERE (job IS NOT NULL OR backfilled_at IS NULL)
			 AND (error_code IS NULL OR error_code != 'notfound') AND next_sync_at <= ?`
		)
		.get(now);
}

/** One scheduler pass: reads history for due accounts, a page at a time, within the budget */
export async function listenbrainzTick(budgetMs = TICK_BUDGET_MS): Promise<void> {
	const deadline = Date.now() + budgetMs;
	const signal = AbortSignal.timeout(budgetMs + 5_000);
	for (const id of dueAccounts(Date.now())) {
		const run = newRunCache();
		while (Date.now() < deadline && !signal.aborted) {
			const r = await runListenbrainzPage(id, signal, run);
			if (r !== 'more') break;
			// A page is one synchronous transaction: let requests that queued up meanwhile run first
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
	}
}

async function tick() {
	if (busy) {
		again = true;
		return;
	}
	busy = true;
	try {
		do {
			again = false;
			await listenbrainzTick();
		} while (again);
	} finally {
		busy = false;
	}
	// An import that outlasted the budget carries on right away rather than waiting for the next minute
	try {
		if (listenbrainzWorkPending(Date.now())) setTimeout(() => void kickListenbrainz(), 1_000).unref();
	} catch {
		/* the database may be closing */
	}
}

/** Starts the scheduler: first pass after 35 s, then every minute */
export function startListenbrainzScheduler() {
	if (stop) return;
	stop = every({ name: 'listenbrainz', firstMs: TICK_FIRST_MS, everyMs: TICK_EVERY_MS, tick });
}

/** Runs a pass now (after connecting or "Sync now"), unless one is running */
export function kickListenbrainz() {
	if (!stop) return; // the scheduler isn't running (tests, scripts)
	setTimeout(() => void tick().catch((e) => console.error('[listenbrainz] tick failed', e)), 0).unref();
}
