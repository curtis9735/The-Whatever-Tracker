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
	validatePassword,
	hashPassword,
	isTrustedDevice,
	rememberDevice,
	safeRedirectTarget,
	verifyPasswordOrDummy
} = await import('./auth');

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
