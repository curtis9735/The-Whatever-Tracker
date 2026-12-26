import path from 'node:path';
import { env } from '$env/dynamic/private';

export const APP_VERSION = __APP_VERSION__;

/**
 * Paths and limits, read at call time (Docker passes env at runtime, not at build time).
 * API credentials live in ./settings.ts because they can also be changed in the UI.
 */
export function cfg() {
	const dataDir = path.resolve(env.DATA_DIR || './data');
	const keep = Number(env.BACKUP_KEEP || 7);
	return {
		dataDir,
		dbPath: path.join(dataDir, 'tracker.db'),
		uploadsDir: path.join(dataDir, 'uploads'),
		backupsDir: path.join(dataDir, 'backups'),
		tmpDir: path.join(dataDir, 'tmp'),
		migrationsDir: path.resolve(env.MIGRATIONS_DIR || './drizzle'),
		// An unreadable value ("7d") must not become NaN: pruning would remove every backup
		backupKeep: Number.isFinite(keep) ? Math.max(1, Math.floor(keep)) : 7
	};
}
