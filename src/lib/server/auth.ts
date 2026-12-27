import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hash, verify } from '@node-rs/argon2';
import type { Cookies } from '@sveltejs/kit';
import { and, count, eq, ne } from 'drizzle-orm';
import { cfg } from './config';
import { db, schema } from './db';

const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL = 30 * DAY;
export const SESSION_COOKIE = 'wt_session';

const ARGON_OPTS = { memoryCost: 19456, timeCost: 2, outputLen: 32, parallelism: 1 };

export function hashPassword(password: string) {
	return hash(password, ARGON_OPTS);
}

export function verifyPassword(passwordHash: string, password: string) {
	return verify(passwordHash, password, ARGON_OPTS).catch(() => false);
}

export function generateSessionToken() {
	return crypto.randomBytes(24).toString('base64url');
}

function sessionIdFromToken(token: string) {
	return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(token: string, userId: number) {
	const session = {
		id: sessionIdFromToken(token),
		userId,
		expiresAt: new Date(Date.now() + SESSION_TTL)
	};
	db().insert(schema.sessions).values(session).run();
	return session;
}

export function validateSessionToken(token: string) {
	const sessionId = sessionIdFromToken(token);
	const row = db()
		.select({ session: schema.sessions, user: schema.users })
		.from(schema.sessions)
		.innerJoin(schema.users, eq(schema.sessions.userId, schema.users.id))
		.where(eq(schema.sessions.id, sessionId))
		.get();
	if (!row) return { session: null, user: null, renewed: false };

	const { session, user } = row;
	if (Date.now() >= session.expiresAt.getTime()) {
		db().delete(schema.sessions).where(eq(schema.sessions.id, sessionId)).run();
		return { session: null, user: null, renewed: false };
	}
	// Sliding renewal: extend once the session is half used up
	let renewed = false;
	if (Date.now() >= session.expiresAt.getTime() - SESSION_TTL / 2) {
		renewed = true;
		session.expiresAt = new Date(Date.now() + SESSION_TTL);
		db()
			.update(schema.sessions)
			.set({ expiresAt: session.expiresAt })
			.where(eq(schema.sessions.id, sessionId))
			.run();
	}
	return {
		session,
		renewed,
		user: {
			id: user.id,
			username: user.username,
			displayName: user.displayName,
			isAdmin: user.isAdmin,
			onboarded: user.onboarded
		}
	};
}

export function invalidateSession(sessionId: string) {
	db().delete(schema.sessions).where(eq(schema.sessions.id, sessionId)).run();
}

/** Ends all of a user's sessions, except `keepSessionId` when given. */
export function invalidateUserSessions(userId: number, keepSessionId?: string) {
	db()
		.delete(schema.sessions)
		.where(
			keepSessionId
				? and(eq(schema.sessions.userId, userId), ne(schema.sessions.id, keepSessionId))
				: eq(schema.sessions.userId, userId)
		)
		.run();
}

export function setSessionCookie(cookies: Cookies, token: string, expiresAt: Date, secure: boolean) {
	cookies.set(SESSION_COOKIE, token, {
		httpOnly: true,
		sameSite: 'lax',
		path: '/',
		secure,
		expires: expiresAt
	});
}

export function clearSessionCookie(cookies: Cookies, secure: boolean) {
	cookies.delete(SESSION_COOKIE, { path: '/', secure });
}

export function userCount() {
	return db().select({ n: count() }).from(schema.users).get()?.n ?? 0;
}

export function normalizeUsername(raw: string) {
	return raw.trim().toLowerCase();
}

export function validateUsername(u: string) {
	if (!/^[a-z0-9._-]{2,32}$/.test(u)) {
		return 'Usernames are 2–32 characters: letters, numbers, dot, dash or underscore.';
	}
	return null;
}

const MIN_PASSWORD_LENGTH = 12;

/** Passwords of 12+ characters that show up on every leaked-password list. */
const COMMON_PASSWORDS = new Set([
	'password1234',
	'password12345',
	'password123456',
	'passwordpassword',
	'password1234567',
	'123456789012',
	'1234567890123',
	'12345678901234',
	'111111111111',
	'000000000000',
	'123123123123',
	'123412341234',
	'112233445566',
	'123456123456',
	'123456654321',
	'987654321098',
	'098765432109',
	'abcdefghijkl',
	'abcdefgh1234',
	'abcd12345678',
	'qwertyuiop12',
	'qwertyuiop123',
	'qwertyuiopasdf',
	'qwertyqwerty',
	'qwerty123456',
	'qwerty1234567',
	'qwertyuiop1234',
	'asdfghjkl123',
	'asdfghjklzxc',
	'asdfasdfasdf',
	'zxcvbnm12345',
	'zxcvbnmasdfg',
	'1q2w3e4r5t6y',
	'1q2w3e4r5t6y7u',
	'1qaz2wsx3edc',
	'1qazxsw23edc',
	'q1w2e3r4t5y6',
	'q1w2e3r4t5y6u7',
	'qazwsxedcrfv',
	'qweasdzxc123',
	'iloveyou1234',
	'iloveyou12345',
	'iloveyou123456',
	'iloveyouiloveyou',
	'letmein12345',
	'letmein123456',
	'letmeinletmein',
	'welcome12345',
	'welcome123456',
	'welcome1234567',
	'welcomewelcome',
	'administrator',
	'administrator1',
	'admin1234567',
	'admin12345678',
	'adminadmin123',
	'changeme1234',
	'changeme12345',
	'changemechangeme',
	'trustno1trustno1',
	'monkey123456',
	'dragon123456',
	'football1234',
	'baseball1234',
	'basketball123',
	'superman1234',
	'batman123456',
	'princess1234',
	'sunshine1234',
	'master123456',
	'shadow123456',
	'michael12345',
	'jennifer1234',
	'charlie12345',
	'starwars1234',
	'passw0rd1234',
	'p@ssw0rd1234',
	'p@ssword1234',
	'pa$$word1234',
	'password!234',
	'password@123',
	'password#123',
	'password123!',
	'mypassword123',
	'mypassword1234',
	'thisismypassword',
	'1234567890qw',
	'1234567890-=',
	'123456789abc',
	'abc123456789',
	'0123456789ab',
	'01234567890123',
	'aaaaaaaaaaaa',
	'zzzzzzzzzzzz',
	'secretsecret1',
	'secret123456',
	'test12345678',
	'testtesttest1',
	'default12345',
	'loveyou123456',
	'freedom12345',
	'computer1234',
	'whatevertracker',
	'thewhatevertracker'
]);

export function validatePassword(p: string) {
	if (p.length < MIN_PASSWORD_LENGTH) return `Passwords need at least ${MIN_PASSWORD_LENGTH} characters.`;
	if (p.length > 256) return 'That password is too long.';
	if (COMMON_PASSWORDS.has(p.toLowerCase()))
		return 'That password is far too common. Pick something less guessable.';
	return null;
}

// --- One-time setup code ---------------------------------------------------------------

let setupCode: string | null = null;

/** Called at server start: prints a setup code to the logs when no account exists yet. */
export function ensureSetupCode() {
	if (userCount() > 0) {
		setupCode = null;
		return;
	}
	if (!setupCode) {
		const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
		setupCode = Array.from(crypto.randomBytes(8), (b) => alphabet[b % alphabet.length]).join('');
	}
	console.log(
		[
			'',
			'================================================================',
			'  The Whatever Tracker: no accounts yet.',
			`  Open /setup in your browser and enter this code:  ${setupCode}`,
			'================================================================',
			''
		].join('\n')
	);
}

export function checkSetupCode(code: string) {
	if (!setupCode) return false;
	const a = Buffer.from(code.trim().toUpperCase());
	const b = Buffer.from(setupCode);
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function clearSetupCode() {
	setupCode = null;
}

// --- Sign-in throttling ---------------------------------------------------------------
//
// Two limits, so that neither many addresses nor many usernames buy unlimited guesses:
//  - per address: 20 failed sign-ins per 15 minutes, whatever usernames were tried
//  - per account: 10 failed sign-ins per 15 minutes, from anywhere. This one still holds if
//    the app is reached without the proxy and the client address can be faked.
// A browser that has signed in to an account before carries a trusted-device cookie and skips
// the per-account limit, so someone guessing at your username can't lock you out.

/** Client IP for throttling. adapter-node throws if ADDRESS_HEADER is set but the request skipped the proxy. */
export function clientAddress(getClientAddress: () => string) {
	try {
		return getClientAddress();
	} catch {
		return 'direct';
	}
}

const WINDOW = 15 * 60 * 1000;

export class FailureCounter {
	private entries = new Map<string, { count: number; resetAt: number }>();
	constructor(
		private max: number,
		private windowMs = WINDOW
	) {}

	allowed(key: string, now = Date.now()) {
		const entry = this.entries.get(key);
		return !entry || entry.resetAt < now || entry.count < this.max;
	}

	fail(key: string, now = Date.now()) {
		const entry = this.entries.get(key);
		if (!entry || entry.resetAt < now) this.entries.set(key, { count: 1, resetAt: now + this.windowMs });
		else entry.count++;
		if (this.entries.size > 5000) {
			for (const [k, v] of this.entries) if (v.resetAt < now) this.entries.delete(k);
			// Still too many live entries (someone is spraying usernames): drop the oldest
			while (this.entries.size > 10_000) {
				const oldest = this.entries.keys().next().value;
				if (oldest === undefined) break;
				this.entries.delete(oldest);
			}
		}
	}

	/** Takes back one counted attempt that turned out to be right. An expired window stays expired. */
	refund(key: string, now = Date.now()) {
		const entry = this.entries.get(key);
		if (!entry || entry.resetAt < now) return;
		// Nothing left to count: the next window starts at the next failure
		if (--entry.count <= 0) this.entries.delete(key);
	}

	clear(key: string) {
		this.entries.delete(key);
	}
}

/**
 * Progressive lockout per account, on top of the 15-minute window above. Once the account limit is
 * hit, each further wrong password (once a lockout ends, or from a trusted device) doubles the
 * lockout, up to a day. A successful sign-in or an admin password reset clears it. In memory, like the other throttles.
 */
export class LockoutTracker {
	private entries = new Map<string, { strikes: number; until: number; touched: number }>();
	constructor(
		private baseMs = WINDOW,
		private maxMs = 24 * 60 * 60 * 1000,
		private maxEntries = 5000
	) {}

	locked(key: string, now = Date.now()) {
		const e = this.entries.get(key);
		return !!e && e.until > now;
	}

	/** This account has been locked out before (and not cleared by a success or reset since). */
	struck(key: string) {
		return this.entries.has(key);
	}

	/** Record a failure made at the account's limit; each one doubles the lockout. */
	strike(key: string, now = Date.now()) {
		const e = this.entries.get(key) ?? { strikes: 0, until: 0, touched: now };
		e.strikes = Math.min(e.strikes + 1, 30);
		e.until = now + Math.min(this.baseMs * 2 ** (e.strikes - 1), this.maxMs);
		e.touched = now;
		this.entries.delete(key);
		this.entries.set(key, e);
		this.prune(now);
	}

	clear(key: string) {
		this.entries.delete(key);
	}

	size() {
		return this.entries.size;
	}

	/** Drop long-expired entries, then hard-cap the map (least recently struck go first). */
	private prune(now: number) {
		if (this.entries.size <= this.maxEntries) return;
		for (const [k, v] of this.entries)
			if (v.until < now && now - v.touched > this.maxMs) this.entries.delete(k);
		while (this.entries.size > this.maxEntries) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			this.entries.delete(oldest);
		}
	}
}

export const accountLockouts = new LockoutTracker();

/** Failed sign-ins (and setup-code guesses) per client address */
export const addressFailures = new FailureCounter(20);
/** Failed sign-ins per username, from any address */
export const accountFailures = new FailureCounter(10);
/** Wrong "current password" when changing it, per user (a stolen session can't brute-force it) */
export const passwordCheckFailures = new FailureCounter(5);

// A wrong username must take as long as a wrong password, or response times reveal which
// usernames exist. Unknown usernames are checked against this throwaway hash.
let dummyHash: Promise<string> | null = null;

export async function verifyPasswordOrDummy(passwordHash: string | null, password: string) {
	if (passwordHash) return verifyPassword(passwordHash, password);
	dummyHash ??= hashPassword(crypto.randomBytes(16).toString('hex'));
	await verifyPassword(await dummyHash, password);
	return false;
}

// --- Trusted devices --------------------------------------------------------------------

const DEVICE_COOKIE = 'wt_device';
let deviceSecret: Buffer | null = null;

/** A random key kept in the data folder, so trusted devices survive restarts and updates. */
function secret() {
	if (deviceSecret) return deviceSecret;
	const file = path.join(cfg().dataDir, 'device-secret');
	try {
		deviceSecret = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
	} catch {
		deviceSecret = null;
	}
	if (!deviceSecret || deviceSecret.length < 32) {
		deviceSecret = crypto.randomBytes(32);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, deviceSecret.toString('hex'), { mode: 0o600 });
	}
	return deviceSecret;
}

function deviceProof(username: string) {
	return crypto.createHmac('sha256', secret()).update(`device:${username}`).digest('base64url');
}

/** This browser has signed in to `username` before. */
export function isTrustedDevice(cookies: Cookies, username: string) {
	const value = cookies.get(DEVICE_COOKIE);
	if (!value || !username) return false;
	const a = Buffer.from(value);
	const b = Buffer.from(deviceProof(username));
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function rememberDevice(cookies: Cookies, username: string, secure: boolean) {
	cookies.set(DEVICE_COOKIE, deviceProof(username), {
		httpOnly: true,
		sameSite: 'lax',
		path: '/',
		secure,
		maxAge: 365 * 24 * 60 * 60
	});
}

// --- Redirects --------------------------------------------------------------------------

/**
 * Where to go after signing in: only ever a page of this app. "//evil.com", "/\evil.com"
 * and the like resolve to another site, so anything not on this origin goes home instead.
 */
export function safeRedirectTarget(next: string | null, origin: string) {
	if (!next || next.includes('\\')) return '/';
	try {
		const target = new URL(next, origin);
		if (target.origin !== origin) return '/';
		const path = `${target.pathname}${target.search}${target.hash}`;
		// "/.//evil.com" normalises to "//evil.com", which a browser reads as another site
		return path.startsWith('/') && !path.startsWith('//') ? path : '/';
	} catch {
		return '/';
	}
}
