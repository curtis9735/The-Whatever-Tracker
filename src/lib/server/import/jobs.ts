// Runs an import in the background, one job per upload. The page polls the status. Nothing is lost
// across a restart: the parsed upload and then the matched plan are kept in DATA_DIR/tmp, and a job
// that was interrupted starts again from them (TMDB answers are cached, so it is quick).

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { cfg } from '../config';
import { applyPlan, kindsOf, previewPlan, resolveOptions, selectFromPlan, type Plan } from './plan';
import type { ImportResult, ImportSelection, JobStatus } from '$lib/import/job-types';
import { getSource } from './sources';
import { readUploads, type UploadedBytes } from './zip';
import { ImportError } from './yamtrack';

interface Job {
	phase: 'matching' | 'importing' | 'done' | 'error';
	done: number;
	total: number;
	result?: ImportResult;
	message?: string;
	/** Lists this upload's import has already made, so running it again goes on in them */
	lists?: Record<string, number>;
	/** What a reviewed import was narrowed down to, so running it again writes the same titles */
	selection?: ImportSelection;
	at: number;
}

const jobs = new Map<string, Job>();
const HOUR = 3_600_000;

const validToken = (token: string) => /^[0-9a-f-]{36}$/.test(token);

function files(userId: number, token: string) {
	const base = path.join(cfg().tmpDir, `import-u${userId}-${token}`);
	return { input: `${base}.input.json`, plan: `${base}.plan.json` };
}

const key = (userId: number, token: string) => `${userId}:${token}`;

function prune() {
	for (const [k, j] of jobs) {
		if (j.phase !== 'matching' && j.phase !== 'importing' && Date.now() - j.at > HOUR) jobs.delete(k);
	}
}

const messageOf = (e: unknown) =>
	e instanceof ImportError ? e.message : 'Something went wrong while importing. Try again.';

/**
 * Reads the upload (quickly, so a wrong file is refused right away), saves what it found, and starts
 * looking the titles up in the background. Returns the token the page follows.
 */
export async function startUpload(
	userId: number,
	sourceId: string,
	uploads: UploadedBytes[]
): Promise<string> {
	const source = getSource(sourceId);
	if (!source) throw new ImportError('Choose where the file comes from.');
	const parsed = source.parse(readUploads(uploads));
	const token = crypto.randomUUID();
	await fs.mkdir(cfg().tmpDir, { recursive: true });
	await fs.writeFile(files(userId, token).input, JSON.stringify({ source: sourceId, parsed }), 'utf8');
	void runMatching(userId, token);
	return token;
}

async function runMatching(userId: number, token: string) {
	prune();
	const job: Job = { phase: 'matching', done: 0, total: 0, at: Date.now() };
	jobs.set(key(userId, token), job);
	const f = files(userId, token);
	try {
		const { source: sourceId, parsed } = JSON.parse(await fs.readFile(f.input, 'utf8'));
		const source = getSource(sourceId);
		if (!source) throw new ImportError('Unknown source.');
		const plan = await source.resolve(parsed, (done, total) => {
			job.done = done;
			job.total = total;
		});
		await fs.writeFile(f.plan, JSON.stringify(plan), 'utf8');
		await fs.rm(f.input, { force: true });
		jobs.delete(key(userId, token));
	} catch (e) {
		if (!(e instanceof ImportError)) console.warn('[import] matching failed', e);
		job.phase = 'error';
		job.message = messageOf(e);
		job.at = Date.now();
		await fs.rm(f.input, { force: true });
	}
}

async function readPlan(userId: number, token: string): Promise<Plan | null> {
	try {
		return JSON.parse(await fs.readFile(files(userId, token).plan, 'utf8')) as Plan;
	} catch {
		return null;
	}
}

/** `since` previews a reviewed import as it would be from that day on */
export async function jobStatus(
	userId: number,
	token: string,
	since: string | null = null
): Promise<JobStatus> {
	if (!validToken(token)) return { state: 'expired' };
	const job = jobs.get(key(userId, token));
	if (job) {
		if (job.phase === 'matching') return { state: 'matching', done: job.done, total: job.total };
		if (job.phase === 'importing') return { state: 'importing', done: job.done, total: job.total };
		if (job.phase === 'done') return { state: 'done', result: job.result! };
		return { state: 'error', message: job.message ?? 'The import failed.' };
	}
	const plan = await readPlan(userId, token);
	if (plan) {
		const shown = plan.review && since ? selectFromPlan(plan, { since, exclude: [] }) : plan;
		// The list pickers stay for every kind in the file, even with all of a kind's titles filtered out
		return { state: 'ready', source: plan.source, preview: previewPlan(userId, shown, kindsOf(plan)) };
	}
	// Interrupted by a restart: pick the lookups up again from the saved upload
	const exists = await fs.stat(files(userId, token).input).then(
		() => true,
		() => false
	);
	if (exists) {
		void runMatching(userId, token);
		return { state: 'matching', done: 0, total: 0 };
	}
	return { state: 'expired' };
}

/** Starts writing the previewed plan, into the lists the person picked */
export async function startApply(
	userId: number,
	token: string,
	asked: Record<string, unknown>,
	includeUnmatched: boolean,
	selection: ImportSelection = { since: null, exclude: [] }
): Promise<void> {
	if (!validToken(token)) throw new ImportError('The upload expired. Choose the file again.');
	const running = jobs.get(key(userId, token));
	if (running && (running.phase === 'importing' || running.phase === 'matching')) return;
	const plan = await readPlan(userId, token);
	if (!plan) throw new ImportError('The upload expired. Choose the file again.');
	// An import that stopped part way goes on with what was chosen then, whatever a reloaded page says
	const chosen = running?.selection ?? selection;
	const narrowed = plan.review ? selectFromPlan(plan, chosen) : plan;
	const options = resolveOptions(
		userId,
		kindsOf(narrowed),
		{ ...asked, ...running?.lists },
		includeUnmatched
	);
	const job: Job = {
		phase: 'importing',
		done: 0,
		total: 0,
		at: Date.now(),
		lists: running?.lists,
		selection: chosen
	};
	jobs.set(key(userId, token), job);
	void applyPlan(userId, narrowed, options, {
		onProgress: (done, total) => {
			job.done = done;
			job.total = total;
		},
		onLists: (made) => {
			job.lists = { ...job.lists, ...made };
		}
	}).then(
		async (result) => {
			job.phase = 'done';
			job.result = result;
			job.at = Date.now();
			await fs.rm(files(userId, token).plan, { force: true });
		},
		(e) => {
			console.warn('[import] applying failed', e);
			// The plan stays, so the person can run it again: what was written is skipped the second time
			job.phase = 'error';
			job.message = 'The import stopped part way. Run it again to finish; what was imported is skipped.';
			job.at = Date.now();
		}
	);
}
