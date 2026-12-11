import crypto from 'node:crypto';
import { env } from '$env/dynamic/private';
import {
	FailureCounter,
	accountFailures,
	accountLockouts,
	hashPassword,
	invalidateUserSessions,
	normalizeUsername,
	userCount,
	validatePassword
} from './auth';
import { findUserByUsername, setPasswordHash } from './services/users';

/**
 * Admin password recovery, for when the only admin forgets their password and there is no email.
 *
 * Whoever can edit the stack's environment variables and read the container log is trusted. With
 * RECOVER_ADMIN on, the server prints a one-time code at start; /setup then takes that code, an
 * admin username and a new password. The code lives in memory only: it expires after an hour, works
 * once, and is burned after too many wrong guesses. Restarting (with the variable still set) is the
 * only way to get a new one.
 */

export const RECOVERY_TTL_MS = 60 * 60 * 1000;
export const RECOVERY_ATTEMPTS_PER_WINDOW = 5;
export const RECOVERY_BURN_AFTER = 10;
export const RECOVERY_ERROR = "That code or username isn't right";
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function recoveryEnabled(value = env.RECOVER_ADMIN) {
	return ['1', 'true', 'yes'].includes((value ?? '').trim().toLowerCase());
}

export type RecoveryResult = { ok: true; username: string } | { ok: false; status: number; message: string };

export class RecoveryManager {
	private code: string | null = null;
	private expiresAt = 0;
	private failures = 0;
	private perAddress = new FailureCounter(RECOVERY_ATTEMPTS_PER_WINDOW);
	private global = new FailureCounter(RECOVERY_ATTEMPTS_PER_WINDOW);

	constructor(
		private opts: {
			now?: () => number;
			enabled?: () => boolean;
			log?: (line: string) => void;
		} = {}
	) {}

	private now() {
		return (this.opts.now ?? Date.now)();
	}
	private log(line: string) {
		(this.opts.log ?? console.log)(line);
	}

	/** Called at server start: makes and prints a code when RECOVER_ADMIN is on and accounts exist. */
	start() {
		this.code = null;
		this.failures = 0;
		if (!(this.opts.enabled ?? recoveryEnabled)() || userCount() === 0) return null;
		this.code = Array.from(crypto.randomBytes(12), (b) => ALPHABET[b % ALPHABET.length]).join('');
		this.expiresAt = this.now() + RECOVERY_TTL_MS;
		this.log(
			[
				'',
				'================================================================',
				'  The Whatever Tracker: ADMIN PASSWORD RECOVERY is on (RECOVER_ADMIN).',
				`  Open /setup in your browser and enter this code:  ${this.code}`,
				'  It works once and expires in 1 hour. Restart to get a new one.',
				'  When you are done, remove RECOVER_ADMIN from the stack.',
				'================================================================',
				''
			].join('\n')
		);
		return this.code;
	}

	/** True while a code can still be used. Expired codes are dropped here. */
	active() {
		if (this.code && this.now() >= this.expiresAt) this.code = null;
		return this.code !== null;
	}

	private matches(code: string) {
		const a = Buffer.from(code.trim().toUpperCase());
		const b = Buffer.from(this.code ?? '');
		// Always compare equal-length buffers, so a wrong-length guess takes the same path
		const same = a.length === b.length && crypto.timingSafeEqual(a, b);
		return this.code !== null && same;
	}

	private fail(address: string) {
		const now = this.now();
		this.perAddress.fail(address, now);
		this.global.fail('all', now);
		this.failures++;
		if (this.failures >= RECOVERY_BURN_AFTER) {
			this.code = null;
			this.log(
				`[recovery] ${RECOVERY_BURN_AFTER} wrong attempts: the recovery code was burned; restart to get a new one.`
			);
		}
		return { ok: false as const, status: 400, message: RECOVERY_ERROR };
	}

	async attempt(input: {
		code: string;
		username: string;
		password: string;
		confirm: string;
		address: string;
	}): Promise<RecoveryResult> {
		if (!this.active()) return { ok: false, status: 400, message: RECOVERY_ERROR };
		const now = this.now();
		if (!this.perAddress.allowed(input.address, now) || !this.global.allowed('all', now)) {
			return { ok: false, status: 429, message: 'Too many attempts. Wait 15 minutes and try again.' };
		}
		const username = normalizeUsername(input.username).slice(0, 64);
		const user = findUserByUsername(username);
		const codeOk = this.matches(input.code);
		if (!codeOk || !user || !user.isAdmin) return this.fail(input.address);

		const err =
			validatePassword(input.password) ??
			(input.password !== input.confirm ? 'The passwords do not match.' : null);
		if (err) return { ok: false, status: 400, message: err };

		// Spend the code before the slow hash, so two simultaneous submissions can't both use it
		this.code = null;
		setPasswordHash(user.id, await hashPassword(input.password));
		invalidateUserSessions(user.id);
		accountFailures.clear(user.username);
		accountLockouts.clear(user.username);
		this.perAddress.clear(input.address);
		this.log('[recovery] Recovery used: remove RECOVER_ADMIN from the stack.');
		return { ok: true, username: user.username };
	}
}

export const recovery = new RecoveryManager();
