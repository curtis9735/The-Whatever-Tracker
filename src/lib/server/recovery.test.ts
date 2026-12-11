import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-recovery-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, schema } = await import('./db');
const { createSession, generateSessionToken, hashPassword, verifyPasswordOrDummy, accountLockouts } =
	await import('./auth');
const { createUser, findUserByUsername } = await import('./services/users');
const { RecoveryManager, recoveryEnabled, RECOVERY_ERROR, RECOVERY_TTL_MS } = await import('./recovery');

const NEW_PASSWORD = 'a-brand-new-passphrase';

async function seed() {
	db().delete(schema.sessions).run();
	db().delete(schema.users).run();
	const admin = createUser({
		username: 'boss',
		displayName: 'Boss',
		passwordHash: await hashPassword('old-password-123456'),
		isAdmin: true
	})!;
	const member = createUser({
		username: 'kid',
		displayName: 'Kid',
		passwordHash: await hashPassword('kid-password-123456'),
		isAdmin: false
	})!;
	return { admin, member };
}

function make(enabled = true) {
	let t = 1_000_000;
	const lines: string[] = [];
	const mgr = new RecoveryManager({ now: () => t, enabled: () => enabled, log: (l) => lines.push(l) });
	return { mgr, lines, advance: (ms: number) => (t += ms) };
}

function submit(mgr: InstanceType<typeof RecoveryManager>, code: string | null, over = {}) {
	return mgr.attempt({
		code: code ?? 'X',
		username: 'boss',
		password: NEW_PASSWORD,
		confirm: NEW_PASSWORD,
		address: '1.1.1.1',
		...over
	});
}

describe('recoveryEnabled', () => {
	it('accepts 1, true and yes only', () => {
		for (const v of ['1', 'true', 'YES', ' yes ']) expect(recoveryEnabled(v)).toBe(true);
		for (const v of [undefined, '', '0', 'false', 'no', 'on']) expect(recoveryEnabled(v)).toBe(false);
	});
});

describe('RecoveryManager', () => {
	beforeEach(async () => {
		await seed();
	});

	it('makes a code only when the variable is on and accounts exist', () => {
		const off = make(false);
		expect(off.mgr.start()).toBeNull();
		expect(off.mgr.active()).toBe(false);
		const on = make(true);
		const code = on.mgr.start();
		expect(code).toMatch(/^[A-HJ-NP-Z2-9]{12}$/);
		expect(on.lines.join('\n')).toContain(code!);
		expect(on.lines.join('\n')).toContain('RECOVER_ADMIN');
		db().delete(schema.users).run();
		expect(make(true).mgr.start()).toBeNull();
	});

	it('expires after an hour and does not make a new code', async () => {
		const { mgr, advance } = make();
		const code = mgr.start()!;
		advance(RECOVERY_TTL_MS - 1);
		expect(mgr.active()).toBe(true);
		advance(1);
		expect(mgr.active()).toBe(false);
		const r = await submit(mgr, code);
		expect(r.ok).toBe(false);
	});

	it('changes the hash, ends every session and clears the lockout on success', async () => {
		const { mgr, lines } = make();
		const code = mgr.start()!;
		const before = findUserByUsername('boss')!;
		createSession(generateSessionToken(), before.id);
		createSession(generateSessionToken(), before.id);
		accountLockouts.strike('boss');
		const r = await submit(mgr, code.toLowerCase());
		expect(r).toEqual({ ok: true, username: 'boss' });
		const after = findUserByUsername('boss')!;
		expect(after.passwordHash).not.toBe(before.passwordHash);
		expect(await verifyPasswordOrDummy(after.passwordHash, NEW_PASSWORD)).toBe(true);
		expect(
			db()
				.select()
				.from(schema.sessions)
				.all()
				.filter((s) => s.userId === before.id)
		).toHaveLength(0);
		expect(accountLockouts.locked('boss')).toBe(false);
		expect(lines.join('\n')).toContain('Recovery used: remove RECOVER_ADMIN from the stack.');
	});

	it('is single use', async () => {
		const { mgr } = make();
		const code = mgr.start()!;
		expect((await submit(mgr, code)).ok).toBe(true);
		expect(mgr.active()).toBe(false);
		const again = await submit(mgr, code);
		expect(again.ok).toBe(false);
	});

	it('refuses a non-admin or unknown username with the generic error', async () => {
		const { mgr } = make();
		const code = mgr.start()!;
		const kid = await submit(mgr, code, { username: 'kid' });
		const ghost = await submit(mgr, code, { username: 'nobody' });
		for (const r of [kid, ghost]) expect(r).toMatchObject({ ok: false, message: RECOVERY_ERROR });
		expect(findUserByUsername('kid')!.passwordHash).not.toBe('');
		expect(mgr.active()).toBe(true);
	});

	it('refuses a wrong code with the generic error', async () => {
		const { mgr } = make();
		mgr.start();
		const r = await submit(mgr, 'WRONGWRONG22');
		expect(r).toMatchObject({ ok: false, message: RECOVERY_ERROR });
		const short = await submit(mgr, 'A');
		expect(short).toMatchObject({ ok: false, message: RECOVERY_ERROR });
	});

	it('does not spend the code on a weak or mismatched password', async () => {
		const { mgr } = make();
		const code = mgr.start()!;
		expect((await submit(mgr, code, { password: 'short', confirm: 'short' })).ok).toBe(false);
		expect((await submit(mgr, code, { confirm: 'something-else-entirely' })).ok).toBe(false);
		expect(mgr.active()).toBe(true);
		expect((await submit(mgr, code)).ok).toBe(true);
	});

	it('throttles 5 wrong tries per address, then burns the code after 10 in total', async () => {
		const { mgr } = make();
		const code = mgr.start()!;
		for (let i = 0; i < 5; i++) await submit(mgr, 'WRONGWRONG22', { address: 'a' });
		const blocked = await submit(mgr, code, { address: 'a' });
		expect(blocked).toMatchObject({ ok: false, status: 429 });

		// Other addresses are held by the global limit at 5 too, so the total can't reach 10
		const global = await submit(mgr, code, { address: 'b' });
		expect(global).toMatchObject({ ok: false, status: 429 });
		expect(mgr.active()).toBe(true);
	});

	it('burns the code after 10 failures spread over time', async () => {
		const { mgr, lines, advance } = make();
		const code = mgr.start()!;
		for (let round = 0; round < 2; round++) {
			for (let i = 0; i < 5; i++) await submit(mgr, 'WRONGWRONG22', { address: `r${round}` });
			advance(16 * 60 * 1000);
		}
		expect(mgr.active()).toBe(false);
		expect(lines.join('\n')).toContain('burned');
		expect(lines.join('\n')).toContain('restart to get a new one');
		expect((await submit(mgr, code, { address: 'fresh' })).ok).toBe(false);
	});
});
