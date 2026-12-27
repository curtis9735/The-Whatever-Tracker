import { describe, expect, it, vi } from 'vitest';
import type { Cookies } from '@sveltejs/kit';

vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-auth-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const {
	FailureCounter,
	LockoutTracker,
	accountFailures,
	accountLockouts,
	addressFailures,
	passwordCheckFailures,
	validatePassword,
	hashPassword,
	isTrustedDevice,
	rememberDevice,
	safeRedirectTarget,
	verifyPasswordOrDummy
} = await import('./auth');
const { createUser } = await import('./services/users');
const login = (await import('../../routes/login/+page.server')).actions.default;
const changePassword = (await import('../../routes/(app)/settings/+page.server')).actions.password;

const ORIGIN = 'https://tracker.example.com';

/** Just enough of SvelteKit's cookie jar for the device cookie. */
function jar(): Cookies {
	const store = new Map<string, string>();
	return {
		get: (name: string) => store.get(name),
		set: (name: string, value: string) => void store.set(name, value)
	} as unknown as Cookies;
}

describe('redirect after signing in', () => {
	it('keeps pages of this app', () => {
		expect(safeRedirectTarget('/items/12?log=2026-10-10#history', ORIGIN)).toBe(
			'/items/12?log=2026-10-10#history'
		);
		expect(safeRedirectTarget('/', ORIGIN)).toBe('/');
		expect(safeRedirectTarget(null, ORIGIN)).toBe('/');
	});

	it('never sends you to another site, however the link is disguised', () => {
		for (const evil of [
			'https://evil.example',
			'//evil.example',
			'/\\evil.example',
			'\\\\evil.example',
			'/\t/evil.example',
			'/\n/evil.example',
			'javascript:alert(1)',
			'data:text/html,hi',
			'http://tracker.example.com/' // same host, but not over https
		]) {
			expect(safeRedirectTarget(evil, ORIGIN), evil).toBe('/');
		}
	});
});

describe('redirect: path tricks that normalise to another site', () => {
	it('sends them home', () => {
		for (const evil of [
			'/.//evil.com',
			'/..//evil.com',
			'/%2e//evil.com',
			'/a/..//evil.com',
			'/\\evil.com'
		]) {
			expect(safeRedirectTarget(evil, ORIGIN), evil).toBe('/');
		}
	});
	it('keeps normal paths', () => {
		expect(safeRedirectTarget('/c/movies?sort=logged#x', ORIGIN)).toBe('/c/movies?sort=logged#x');
	});
});

describe('password rules', () => {
	it('needs 12 characters', () => {
		expect(validatePassword('elevenchars')).toMatch(/at least 12/);
		expect(validatePassword('twelve-chars')).toBeNull();
	});
	it('refuses very common passwords, any case', () => {
		for (const p of ['password1234', 'PassWord1234', 'qwertyuiop12', '123456789012']) {
			expect(validatePassword(p), p).toMatch(/too common/);
		}
	});
	it('refuses absurdly long ones', () => {
		expect(validatePassword('x'.repeat(257))).toMatch(/too long/);
	});
});

describe('progressive lockout', () => {
	const MIN = 60_000;
	it('doubles each time, caps at the maximum and is cleared by clear()', () => {
		const l = new LockoutTracker(15 * MIN, 24 * 60 * MIN);
		const t = 1_000_000;
		expect(l.locked('a', t)).toBe(false);
		l.strike('a', t);
		expect(l.locked('a', t + 14 * MIN)).toBe(true);
		expect(l.locked('a', t + 15 * MIN + 1)).toBe(false);
		l.strike('a', t);
		expect(l.locked('a', t + 29 * MIN)).toBe(true);
		expect(l.locked('a', t + 30 * MIN + 1)).toBe(false);
		l.strike('a', t);
		expect(l.locked('a', t + 59 * MIN)).toBe(true);
		for (let i = 0; i < 20; i++) l.strike('a', t);
		expect(l.locked('a', t + 24 * 60 * MIN - 1)).toBe(true);
		expect(l.locked('a', t + 24 * 60 * MIN + 1)).toBe(false);
		expect(l.struck('a')).toBe(true);
		l.clear('a');
		expect(l.struck('a')).toBe(false);
		expect(l.locked('a', t)).toBe(false);
	});
	it('stays bounded when someone sprays usernames', () => {
		const l = new LockoutTracker(MIN, 10 * MIN, 100);
		for (let i = 0; i < 1000; i++) l.strike(`user${i}`, 1_000_000 + i);
		expect(l.size()).toBeLessThanOrEqual(100);
		expect(l.locked('user999', 1_000_000 + 1000)).toBe(true);
	});
});

describe('failure counters', () => {
	it('allow up to the limit, then block until the window passes', () => {
		const c = new FailureCounter(3, 1000);
		const t = 1_000_000;
		for (let i = 0; i < 3; i++) {
			expect(c.allowed('k', t)).toBe(true);
			c.fail('k', t);
		}
		expect(c.allowed('k', t)).toBe(false);
		expect(c.allowed('other', t)).toBe(true);
		expect(c.allowed('k', t + 1001)).toBe(true);
	});

	it('stay bounded under a username spray', () => {
		const c = new FailureCounter(1, 10 ** 9);
		for (let i = 0; i < 30_000; i++) c.fail(`u${i}`, 1_000_000);
		expect(c.allowed('u29999', 1_000_000)).toBe(false);
		expect(c.allowed('u0', 1_000_000)).toBe(true); // oldest were dropped
	});

	it('are cleared by a success', () => {
		const c = new FailureCounter(1);
		c.fail('k');
		expect(c.allowed('k')).toBe(false);
		c.clear('k');
		expect(c.allowed('k')).toBe(true);
	});
});

describe('taking back a counted attempt', () => {
	it('gives one back, never below zero', () => {
		const c = new FailureCounter(2, 1000);
		c.fail('k', 0);
		c.fail('k', 0);
		c.refund('k', 0);
		expect(c.allowed('k', 0)).toBe(true);
		c.refund('k', 0);
		c.refund('k', 0);
		c.fail('k', 0);
		expect(c.allowed('k', 0)).toBe(true);
		c.fail('k', 0);
		expect(c.allowed('k', 0)).toBe(false);
	});

	it('leaves no window behind, and does not bring back an expired one', () => {
		const c = new FailureCounter(1, 1000);
		c.fail('k', 0);
		c.refund('k', 0);
		// The next window starts at the next failure, not at the refunded attempt
		c.fail('k', 900);
		expect(c.allowed('k', 1500)).toBe(false);
		c.refund('k', 2000);
		c.refund('unknown', 2000);
		expect(c.allowed('k', 2000)).toBe(true);
		c.fail('k', 2000);
		expect(c.allowed('k', 2000)).toBe(false);
	});
});

const PASSWORD = 'a-long-enough-passphrase';
let people = 0;
let addresses = 0;
const nextAddress = () => `10.0.0.${++addresses}`;

async function account() {
	const username = `limit${++people}`;
	const user = createUser({ username, displayName: username, passwordHash: await hashPassword(PASSWORD) })!;
	return { id: user.id, username };
}

/** One sign-in through the real action: the status it answers with (303 = signed in). */
async function signIn(username: string, password: string, address: string, cookies = jar()) {
	const body = new FormData();
	body.set('username', username);
	body.set('password', password);
	try {
		const result = await login({
			request: new Request(`${ORIGIN}/login`, { method: 'POST', body }),
			cookies,
			getClientAddress: () => address,
			url: new URL(`${ORIGIN}/login`)
		} as never);
		return (result as { status: number }).status;
	} catch (e) {
		return (e as { status: number }).status;
	}
}

const tally = (statuses: number[]) =>
	statuses.reduce<Record<number, number>>((n, s) => ({ ...n, [s]: (n[s] ?? 0) + 1 }), {});

describe('sign-in limits', () => {
	const MIN = 60_000;

	it('hold for a burst of guesses from one address', async () => {
		const address = nextAddress();
		const statuses = await Promise.all(
			Array.from({ length: 30 }, (_, i) => signIn(`nobody${i}`, 'wrong', address))
		);
		expect(tally(statuses)).toEqual({ 400: 20, 429: 10 });
	});

	it('hold for a burst against one account, which is locked out once', async () => {
		const { username } = await account();
		const statuses = await Promise.all(
			Array.from({ length: 25 }, () => signIn(username, 'wrong', nextAddress()))
		);
		expect(tally(statuses)).toEqual({ 400: 10, 429: 15 });
		expect(accountLockouts.locked(username, Date.now() + 14 * MIN)).toBe(true);
		expect(accountLockouts.locked(username, Date.now() + 16 * MIN)).toBe(false);
	});

	it('let the right password in on the last allowed try for an account', async () => {
		const { username } = await account();
		for (let i = 0; i < 9; i++) expect(await signIn(username, 'wrong', nextAddress())).toBe(400);
		expect(accountLockouts.struck(username)).toBe(false);
		expect(await signIn(username, PASSWORD, nextAddress())).toBe(303);
		// Starting again from nothing: ten wrong ones, then refused
		for (let i = 0; i < 10; i++) expect(await signIn(username, 'wrong', nextAddress())).toBe(400);
		expect(accountLockouts.locked(username)).toBe(true);
		expect(await signIn(username, PASSWORD, nextAddress())).toBe(429);
	});

	it('do not use up an address with successful sign-ins', async () => {
		const { username } = await account();
		const address = nextAddress();
		for (let i = 0; i < 19; i++) expect(await signIn(`stranger${i}`, 'wrong', address)).toBe(400);
		// The twentieth try succeeds, and leaves exactly one wrong guess over
		expect(await signIn(username, PASSWORD, address)).toBe(303);
		expect(await signIn(username, PASSWORD, address)).toBe(303);
		expect(await signIn('stranger19', 'wrong', address)).toBe(400);
		expect(await signIn(username, PASSWORD, address)).toBe(429);
	});

	it('let several right sign-ins arrive at once', async () => {
		const { username } = await account();
		const address = nextAddress();
		const statuses = await Promise.all(Array.from({ length: 5 }, () => signIn(username, PASSWORD, address)));
		expect(tally(statuses)).toEqual({ 303: 5 });
		expect(accountFailures.allowed(username)).toBe(true);
		for (let i = 0; i < 20; i++) expect(await signIn(`other${i}`, 'wrong', address)).toBe(400);
		expect(addressFailures.allowed(address)).toBe(false);
	});

	it('still add a strike for each wrong password from a trusted browser past the limit', async () => {
		const { username } = await account();
		const cookies = jar();
		expect(await signIn(username, PASSWORD, nextAddress(), cookies)).toBe(303);
		for (let i = 0; i < 11; i++) expect(await signIn(username, 'wrong', nextAddress(), cookies)).toBe(400);
		// Two strikes: the tenth and eleventh
		expect(accountLockouts.locked(username, Date.now() + 29 * MIN)).toBe(true);
		expect(accountLockouts.locked(username, Date.now() + 31 * MIN)).toBe(false);
	});
});

describe('current-password limit', () => {
	async function change(userId: number, current: string) {
		const body = new FormData();
		body.set('current', current);
		body.set('next', 'another-long-passphrase');
		const result = await changePassword({
			request: new Request(`${ORIGIN}/settings`, { method: 'POST', body }),
			locals: { user: { id: userId } },
			cookies: jar(),
			url: new URL(`${ORIGIN}/settings`)
		} as never);
		return (result as { status?: number }).status ?? 200;
	}

	it('holds for a burst of guesses', async () => {
		const { id } = await account();
		const statuses = await Promise.all(Array.from({ length: 12 }, () => change(id, 'wrong')));
		expect(tally(statuses)).toEqual({ 400: 5, 429: 7 });
	});

	it('lets the right password through on the last allowed try, and starts again', async () => {
		const { id } = await account();
		for (let i = 0; i < 4; i++) expect(await change(id, 'wrong')).toBe(400);
		expect(await change(id, PASSWORD)).toBe(200);
		expect(passwordCheckFailures.allowed(String(id))).toBe(true);
		for (let i = 0; i < 5; i++) expect(await change(id, 'wrong')).toBe(400);
		expect(await change(id, 'another-long-passphrase')).toBe(429);
	});
});

describe('trusted devices', () => {
	it('recognise a browser that signed in to that account, and only that account', () => {
		const cookies = jar();
		expect(isTrustedDevice(cookies, 'daniel')).toBe(false);
		rememberDevice(cookies, 'daniel', true);
		expect(isTrustedDevice(cookies, 'daniel')).toBe(true);
		expect(isTrustedDevice(cookies, 'someone-else')).toBe(false);
		expect(isTrustedDevice(cookies, '')).toBe(false);
	});

	it('cannot be forged', () => {
		const cookies = jar();
		cookies.set('wt_device', 'made-up-value', { path: '/' });
		expect(isTrustedDevice(cookies, 'daniel')).toBe(false);
	});
});

describe('password checks', () => {
	it('an unknown user is checked against a throwaway hash and always fails', async () => {
		expect(await verifyPasswordOrDummy(null, 'anything')).toBe(false);
		const real = await hashPassword('correct horse');
		expect(await verifyPasswordOrDummy(real, 'correct horse')).toBe(true);
		expect(await verifyPasswordOrDummy(real, 'wrong')).toBe(false);
	});
});
