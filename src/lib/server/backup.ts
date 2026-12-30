import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config';
import { rawDb } from './db';
import { every } from './scheduler';
import { pruneProviderCache } from './providers/util';

function stamp(d = new Date()) {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/** Consistent snapshot of the live database (safe while the app is running). */
function runBackup(now = new Date()) {
	const { backupsDir, backupKeep } = cfg();
	fs.mkdirSync(backupsDir, { recursive: true });
	const file = path.join(backupsDir, `tracker-${stamp(now)}.db`);
	if (!fs.existsSync(file)) {
		// Written under another name first, so an interrupted write never counts as the day's backup
		for (const n of fs.readdirSync(backupsDir))
			if (/^tracker-\d{8}\.db\.tmp$/.test(n)) fs.rmSync(path.join(backupsDir, n), { force: true });
		const tmp = `${file}.tmp`;
		try {
			rawDb().prepare('VACUUM INTO ?').run(tmp);
			fs.renameSync(tmp, file);
		} catch (e) {
			fs.rmSync(tmp, { force: true });
			throw e;
		}
		console.log(`[backup] wrote ${file}`);
	}
	const old = listBackups().slice(backupKeep);
	for (const b of old) fs.rmSync(path.join(backupsDir, b.name), { force: true });
}

/**
 * A copy taken before a one-time change to the data, as tracker-before-<what>-YYYYMMDD.db. That name
 * isn't one the daily backups use, so they never delete it. Returns the path, or null on a new
 * install, which has nothing to protect. Throws if the copy can't be written.
 */
export function backUpBefore(what: string, now = new Date()): string | null {
	const sqlite = rawDb();
	if (!sqlite.prepare('SELECT 1 FROM items LIMIT 1').get()) return null;
	const { backupsDir } = cfg();
	fs.mkdirSync(backupsDir, { recursive: true });
	const file = path.join(backupsDir, `tracker-before-${what}-${stamp(now)}.db`);
	if (!fs.existsSync(file)) {
		// Under another name first, so an interrupted write is never taken for the backup
		const tmp = `${file}.tmp`;
		fs.rmSync(tmp, { force: true });
		try {
			sqlite.prepare('VACUUM INTO ?').run(tmp);
			fs.renameSync(tmp, file);
		} catch (e) {
			fs.rmSync(tmp, { force: true });
			throw e;
		}
		console.log(`[migrate] wrote ${file}`);
	}
	return file;
}

export function listBackups() {
	const { backupsDir } = cfg();
	if (!fs.existsSync(backupsDir)) return [];
	return fs
		.readdirSync(backupsDir)
		.filter((n) => /^tracker-\d{8}\.db$/.test(n))
		.map((name) => {
			const st = fs.statSync(path.join(backupsDir, name));
			return { name, size: st.size, modified: st.mtime };
		})
		.sort((a, b) => b.name.localeCompare(a.name));
}

let stopTimer: (() => void) | null = null;

/** Checks hourly; takes one snapshot per day (after 3am local) and tidies the provider cache. */
export function startBackupScheduler() {
	if (stopTimer) return;
	stopTimer = every({
		name: 'backup',
		firstMs: 30_000,
		everyMs: 60 * 60 * 1000,
		tick: () => {
			const now = new Date();
			const today = `tracker-${stamp(now)}.db`;
			const hasToday = listBackups().some((b) => b.name === today);
			if (!hasToday && (now.getHours() >= 3 || listBackups().length === 0)) runBackup(now);
			pruneProviderCache();
		}
	});
}
