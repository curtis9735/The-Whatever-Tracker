import { rawDb } from '../../db';
import { keys } from '../../settings';
import { newRunCache } from './shared';
import { runPage } from './sync';
import { enrichNext, tracklistNext } from './enrich';

// --- In the background ---------------------------------------------------------------------------

const TICK_FIRST_MS = 30_000;
const TICK_EVERY_MS = 60_000;
const TICK_BUDGET_MS = 50_000;

let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
let again = false;

/** Accounts whose turn it is: a job that can continue, or a sync that is due */
function dueAccounts(now: number): number[] {
	return (
		rawDb()
			.prepare(
				`SELECT user_id AS id FROM lastfm_accounts
				 WHERE next_sync_at <= ? AND (error_code IS NULL OR error_code NOT IN ('auth', 'notfound'))
				 ORDER BY next_sync_at, user_id`
			)
			.all(now) as { id: number }[]
	).map((r) => r.id);
}

/** True while some account still has a window job running that can make progress */
export function backfillsRunning(now: number) {
	if (!keys().lastfmKey) return false; // nothing can run without the key
	return !!rawDb()
		.prepare(
			`SELECT 1 FROM lastfm_accounts WHERE (job IS NOT NULL OR backfilled_at IS NULL)
			 AND (error_code IS NULL OR error_code NOT IN ('auth', 'notfound')) AND next_sync_at <= ?`
		)
		.get(now);
}

/** One scheduler pass: reads history for due accounts, then does idle work */
export async function lastfmTick(budgetMs = TICK_BUDGET_MS): Promise<void> {
	if (!keys().lastfmKey) return;
	const deadline = Date.now() + budgetMs;
	const signal = AbortSignal.timeout(budgetMs + 5_000);
	for (const id of dueAccounts(Date.now())) {
		const run = newRunCache();
		while (Date.now() < deadline && !signal.aborted) {
			const r = await runPage(id, signal, run);
			if (r !== 'more') break;
			// A page is one synchronous transaction (about 100 ms here, several times that on a slow NAS):
			// let the requests that queued up meanwhile run before the next one starts
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
	}
	// Once every backfill is idle, the slow details fill-in uses what is left of the budget
	if (!backfillsRunning(Date.now())) await idleWork(deadline, signal);
}

const ENRICH_EVERY_MS = 2_000;

const sleep = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(t);
			signal?.removeEventListener('abort', done);
			resolve();
		};
		const t = setTimeout(done, ms);
		signal?.addEventListener('abort', done, { once: true });
	});

/** Work for when no history is being read: the details fill-in, about one album every 2 s */
async function idleWork(deadline: number, signal: AbortSignal): Promise<void> {
	// Details first; once none are pending, tracklists for albums that were filled in before they were kept
	while (
		Date.now() < deadline &&
		!signal.aborted &&
		((await enrichNext(signal)) || (await tracklistNext(signal)))
	) {
		if (Date.now() + ENRICH_EVERY_MS >= deadline) break;
		await sleep(ENRICH_EVERY_MS, signal);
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
			await lastfmTick();
		} while (again);
	} catch (e) {
		console.error('[lastfm] tick failed', e);
	} finally {
		busy = false;
	}
	// An import that outlasted the budget carries on right away rather than waiting for the next minute
	try {
		if (backfillsRunning(Date.now())) setTimeout(() => void tick(), 1_000).unref();
	} catch {
		/* the database may be closing */
	}
}

/** Starts the scheduler: first pass after 30 s, then every minute */
export function startLastfmScheduler() {
	if (timer) return;
	setTimeout(() => void tick(), TICK_FIRST_MS).unref();
	timer = setInterval(() => void tick(), TICK_EVERY_MS);
	timer.unref();
}

/** Runs a pass now (after connecting, "Sync now" or saving the API key), unless one is running */
export function kickLastfm() {
	if (!timer) return; // the scheduler isn't running (tests, scripts)
	setTimeout(() => void tick(), 0).unref();
}
