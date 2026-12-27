import { afterEach, describe, expect, it, vi } from 'vitest';

// Point the app at a throwaway data directory before anything opens the database
vi.mock('$env/dynamic/private', async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-gate-'));
	return { env: { DATA_DIR: dir, MIGRATIONS_DIR: path.resolve('drizzle') } };
});

const { db, schema } = await import('./db');
const auth = await import('./auth');
const { handle } = await import('../../hooks.server');
const admin = await import('../../routes/(app)/admin/users/+page.server');

const DAY = 24 * 60 * 60 * 1000;
const ORIGIN = 'http://localhost';

let n = 0;
function person(isAdmin = false) {
	n++;
	return db()
		.insert(schema.users)
		.values({ username: `person${n}`, displayName: `Person ${n}`, passwordHash: 'x', isAdmin })
		.returning()
		.get();
}

function signedIn(userId: number) {
	const token = auth.generateSessionToken();
	return { token, session: auth.createSession(token, userId) };
}

const sessionIds = () =>
	db()
		.select()
		.from(schema.sessions)
		.all()
		.map((s) => s.id);

/** A request through the server hook, with or without a session cookie. */
async function visit(path: string, token?: string, method = 'GET') {
	const cookies = { get: () => token, set: vi.fn(), delete: vi.fn() };
	const event = {
		request: new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN } }),
		url: new URL(`${ORIGIN}${path}`),
		cookies,
		locals: {} as { user?: { id: number } | null }
	};
	const resolve = vi.fn(async () => new Response('ok'));
	try {
		const response = await handle({ event, resolve } as never);
		return { status: response.status, location: null, response, resolve, cookies, event };
	} catch (e) {
		const { status, location } = e as { status: number; location?: string };
		return { status, location: location ?? null, response: null, resolve, cookies, event };
	}
}

afterEach(() => vi.useRealTimers());

describe('sessions', () => {
	const start = Date.UTC(2026, 0, 1);

	it('are renewed past half their life, and refused and deleted once expired', () => {
		vi.useFakeTimers({ toFake: ['Date'], now: start });
		const user = person();
		const { token, session } = signedIn(user.id);
		expect(session.expiresAt.getTime()).toBe(start + 30 * DAY);

		vi.setSystemTime(start + 14 * DAY);
		expect(auth.validateSessionToken(token)).toMatchObject({ renewed: false, user: { id: user.id } });

		vi.setSystemTime(start + 16 * DAY);
		const renewed = auth.validateSessionToken(token);
		expect(renewed.renewed).toBe(true);
		expect(renewed.session!.expiresAt.getTime()).toBe(start + 46 * DAY);

		// Past the first expiry, so only the renewal keeps it alive
		vi.setSystemTime(start + 31 * DAY);
		expect(auth.validateSessionToken(token).user?.id).toBe(user.id);

		// That visit renewed it again
		vi.setSystemTime(start + 61 * DAY);
		expect(auth.validateSessionToken(token)).toMatchObject({ session: null, user: null });
		expect(sessionIds()).not.toContain(session.id);
	});

	it('can all be ended but one', () => {
		const user = person();
		const other = person();
		const [a, b, c] = [signedIn(user.id), signedIn(user.id), signedIn(user.id)];
		const theirs = signedIn(other.id);

		auth.invalidateUserSessions(user.id, b.session.id);
		expect(auth.validateSessionToken(a.token).user).toBeNull();
		expect(auth.validateSessionToken(b.token).user?.id).toBe(user.id);
		expect(auth.validateSessionToken(c.token).user).toBeNull();
		expect(auth.validateSessionToken(theirs.token).user?.id).toBe(other.id);

		auth.invalidateUserSessions(user.id);
		expect(auth.validateSessionToken(b.token).user).toBeNull();
		expect(auth.validateSessionToken(theirs.token).user?.id).toBe(other.id);
	});
});

describe('the sign-in gate', () => {
	it('sends a signed-out visitor to sign in from private pages', async () => {
		person();
		for (const path of ['/', '/settings', '/admin/users', '/settings?tab=1']) {
			const res = await visit(path);
			expect(res, path).toMatchObject({ status: 303, location: `/login?next=${encodeURIComponent(path)}` });
			expect(res.resolve).not.toHaveBeenCalled();
		}
	});

	it('refuses uploads to a signed-out visitor', async () => {
		const res = await visit('/media/u1/photo.webp');
		expect(res.status).toBe(401);
		expect(res.resolve).not.toHaveBeenCalled();
	});

	it('opens share links and the sign-in page', async () => {
		for (const path of ['/login', '/s/abc', '/s/abc/items/1']) {
			const res = await visit(path);
			expect(res.status, path).toBe(200);
			expect(res.resolve).toHaveBeenCalled();
		}
	});

	it('keeps share links out of search engines, caches and referrers', async () => {
		const { response } = await visit('/s/abc');
		expect(response!.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
		expect(response!.headers.get('Referrer-Policy')).toBe('no-referrer');
		expect(response!.headers.get('Cache-Control')).toBe('private, no-store');

		const page = await visit('/login');
		expect(page.response!.headers.get('X-Robots-Tag')).toBeNull();
		expect(page.response!.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
	});

	it('lets a live session in, and drops the cookie of an expired one', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) });
		const user = person();
		const { token } = signedIn(user.id);
		const live = await visit('/settings', token);
		expect(live.status).toBe(200);
		expect(live.event.locals.user?.id).toBe(user.id);

		vi.setSystemTime(Date.UTC(2026, 2, 1));
		const stale = await visit('/settings', token);
		expect(stale.status).toBe(303);
		expect(stale.cookies.delete).toHaveBeenCalledWith(auth.SESSION_COOKIE, { path: '/' });
	});

	it('sends the renewed session cookie', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) });
		const { token } = signedIn(person().id);
		expect((await visit('/settings', token)).cookies.set).not.toHaveBeenCalled();

		vi.setSystemTime(Date.UTC(2026, 0, 20));
		const res = await visit('/settings', token);
		expect(res.cookies.set).toHaveBeenCalledWith(
			auth.SESSION_COOKIE,
			token,
			expect.objectContaining({ expires: new Date(Date.UTC(2026, 0, 20) + 30 * DAY) })
		);
	});
});

describe('the accounts page', () => {
	it('is for admins only, page and actions alike', async () => {
		const member = person();
		const target = person();
		const locals = { user: { id: member.id, isAdmin: false }, sessionId: null };
		const before = db().select().from(schema.users).all();
		const forbidden = { status: 403 };

		await expect(admin.load({ locals } as never)).rejects.toMatchObject(forbidden);
		expect(Object.keys(admin.actions).sort()).toEqual(['create', 'delete', 'reset', 'toggleAdmin']);
		for (const [name, action] of Object.entries(admin.actions)) {
			const body = new FormData();
			body.set('id', String(target.id));
			body.set('username', 'intruder');
			body.set('password', 'a-long-enough-passphrase');
			body.set('confirm', target.username);
			const request = new Request(`${ORIGIN}/admin/users`, { method: 'POST', body });
			await expect(action({ request, locals } as never), name).rejects.toMatchObject(forbidden);
		}
		expect(db().select().from(schema.users).all()).toEqual(before);
	});
});
