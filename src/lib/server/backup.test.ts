import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-backup-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle'), BACKUP_KEEP: '3' } };
});

// Capture the scheduler's tick so the backup logic runs without any timers
let tick: () => void = () => {};
vi.mock('./scheduler', () => ({
	every: (opts: { tick: () => void }) => {
		tick = opts.tick;
		return () => {};
	}
}));
const pruned = vi.fn();
vi.mock('./providers/util', () => ({ pruneProviderCache: () => pruned() }));

const fs = await import('node:fs');
const path = await import('node:path');
const { env } = await import('$env/dynamic/private');
const { cfg } = await import('./config');
const { default: Database } = await import('better-sqlite3');
const { db, rawDb, schema } = await import('./db');
const { listBackups, startBackupScheduler } = await import('./backup');

const name = (y: number, m: number, d: number) =>
	`tracker-${y}${String(m).padStart(2, '0')}${String(d).padStart(2, '0')}.db`;
const dir = () => cfg().backupsDir;
const names = () => listBackups().map((b) => b.name);

beforeEach(() => {
	fs.rmSync(dir(), { recursive: true, force: true });
	pruned.mockClear();
	env.BACKUP_KEEP = '3';
	vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => vi.useRealTimers());

startBackupScheduler();
startBackupScheduler(); // a second call is a no-op

const at = (y: number, m: number, d: number, h: number) => vi.setSystemTime(new Date(y, m - 1, d, h, 0));
const seed = (...files: string[]) => {
	fs.mkdirSync(dir(), { recursive: true });
	for (const f of files) fs.writeFileSync(path.join(dir(), f), 'x');
};

describe('listBackups', () => {
	it('is empty without a backups folder', () => {
		expect(listBackups()).toEqual([]);
	});

	it('lists only tracker-YYYYMMDD.db files, newest first, with sizes', () => {
		seed(
			name(2026, 1, 5),
			name(2026, 3, 1),
			name(2025, 12, 31),
			'tracker-2026.db',
			'notes.txt',
			'tracker-20260101.db.bak'
		);
		const list = listBackups();
		expect(list.map((b) => b.name)).toEqual([name(2026, 3, 1), name(2026, 1, 5), name(2025, 12, 31)]);
		expect(list[0].size).toBe(1);
		expect(list[0].modified).toBeInstanceOf(Date);
	});
});

describe('the backup tick', () => {
	it('writes a real, readable copy of the database named for the day', () => {
		db().insert(schema.users).values({ username: 'bk', displayName: 'Bk', passwordHash: 'x' }).run();
		at(2026, 6, 10, 4);
		tick();
		expect(names()).toEqual([name(2026, 6, 10)]);
		const file = path.join(dir(), name(2026, 6, 10));
		expect(fs.statSync(file).size).toBeGreaterThan(0);
		const head = fs.readFileSync(file).subarray(0, 15).toString();
		expect(head).toBe('SQLite format 3');
		expect(pruned).toHaveBeenCalledTimes(1);
		// It really is a snapshot of the live data
		const copy = new Database(file, { readonly: true });
		expect(copy.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'bk'").get()).toEqual({ n: 1 });
		copy.close();
	});

	it('takes one snapshot a day: a second tick the same day does nothing', () => {
		at(2026, 6, 10, 4);
		tick();
		const before = fs.statSync(path.join(dir(), name(2026, 6, 10))).mtimeMs;
		at(2026, 6, 10, 9);
		tick();
		expect(names()).toEqual([name(2026, 6, 10)]);
		expect(fs.statSync(path.join(dir(), name(2026, 6, 10))).mtimeMs).toBe(before);
		expect(pruned).toHaveBeenCalledTimes(2); // the cache is tidied every check
	});

	it('waits until 3am, unless there is no backup at all yet', () => {
		seed(name(2026, 6, 9));
		at(2026, 6, 10, 2);
		tick();
		expect(names()).toEqual([name(2026, 6, 9)]);
		at(2026, 6, 10, 3);
		tick();
		expect(names()).toEqual([name(2026, 6, 10), name(2026, 6, 9)]);

		fs.rmSync(dir(), { recursive: true, force: true });
		at(2026, 6, 11, 1);
		tick(); // first ever: no waiting
		expect(names()).toEqual([name(2026, 6, 11)]);
	});

	it('keeps the newest BACKUP_KEEP backups and removes the rest', () => {
		seed(name(2026, 6, 1), name(2026, 6, 2), name(2026, 6, 3), name(2026, 6, 4), 'unrelated.txt');
		at(2026, 6, 5, 5);
		tick();
		expect(names()).toEqual([name(2026, 6, 5), name(2026, 6, 4), name(2026, 6, 3)]);
		// Files that are not backups are never touched
		expect(fs.existsSync(path.join(dir(), 'unrelated.txt'))).toBe(true);
	});

	it('prunes against the configured limit, and never below one', () => {
		seed(name(2026, 6, 1), name(2026, 6, 2));
		env.BACKUP_KEEP = '0';
		at(2026, 6, 3, 5);
		tick();
		expect(names()).toEqual([name(2026, 6, 3)]);
		env.BACKUP_KEEP = '10';
		seed(name(2026, 5, 1), name(2026, 5, 2));
		at(2026, 6, 4, 5);
		tick();
		expect(names()).toHaveLength(4);
	});

	it('keeps the default seven when BACKUP_KEEP is not a number', () => {
		seed(...[1, 2, 3, 4, 5, 6, 7, 8].map((d) => name(2026, 6, d)));
		env.BACKUP_KEEP = '14 days';
		at(2026, 6, 9, 5);
		tick();
		expect(names()).toEqual([9, 8, 7, 6, 5, 4, 3].map((d) => name(2026, 6, d)));
	});

	it('rounds a fraction down', () => {
		env.BACKUP_KEEP = '2.9';
		expect(cfg().backupKeep).toBe(2);
	});

	it('leaves no backup behind when the write fails part way, and retries', () => {
		at(2026, 6, 10, 4);
		const spy = vi.spyOn(rawDb(), 'prepare').mockImplementationOnce(
			() =>
				({
					run: (file: string) => {
						fs.writeFileSync(file, 'partial');
						throw new Error('disk full');
					}
				}) as never
		);
		expect(() => tick()).toThrow('disk full');
		spy.mockRestore();
		expect(fs.readdirSync(dir())).toEqual([]);
		tick();
		expect(names()).toEqual([name(2026, 6, 10)]);
	});

	it('clears out what an interrupted write left, then writes', () => {
		seed(`${name(2026, 6, 9)}.tmp`, `${name(2026, 6, 10)}.tmp`);
		at(2026, 6, 10, 4);
		tick();
		expect(fs.readdirSync(dir())).toEqual([name(2026, 6, 10)]);
	});

	it('orders by date in the name, not by file time', () => {
		seed(name(2026, 6, 4), name(2026, 6, 3), name(2026, 6, 2));
		// The oldest by name has the newest file time: it must still be the one to go
		fs.utimesSync(path.join(dir(), name(2026, 6, 2)), new Date(), new Date());
		fs.utimesSync(path.join(dir(), name(2026, 6, 4)), new Date(2000, 0, 1), new Date(2000, 0, 1));
		at(2026, 6, 5, 5);
		tick();
		expect(names()).toEqual([name(2026, 6, 5), name(2026, 6, 4), name(2026, 6, 3)]);
	});
});
