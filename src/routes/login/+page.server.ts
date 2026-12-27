import { fail, redirect } from '@sveltejs/kit';
import { formString } from '$lib/server/forms';
import { findUserByUsername } from '$lib/server/services/users';
import {
	accountFailures,
	accountLockouts,
	addressFailures,
	clientAddress,
	createSession,
	generateSessionToken,
	isTrustedDevice,
	normalizeUsername,
	rememberDevice,
	safeRedirectTarget,
	setSessionCookie,
	userCount,
	verifyPasswordOrDummy
} from '$lib/server/auth';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (userCount() === 0) redirect(303, '/setup');
	if (locals.user) redirect(303, safeRedirectTarget(url.searchParams.get('next'), url.origin));
	return { recovered: url.searchParams.get('recovered') === '1' };
};

export const actions: Actions = {
	default: async ({ request, cookies, getClientAddress, url }) => {
		const form = await request.formData();
		const username = normalizeUsername(formString(form, 'username')).slice(0, 64);
		const password = formString(form, 'password').slice(0, 256);
		const address = clientAddress(getClientAddress);
		const trusted = isTrustedDevice(cookies, username);

		if (
			!addressFailures.allowed(address) ||
			(!trusted && (accountLockouts.locked(username) || !accountFailures.allowed(username)))
		) {
			return fail(429, { username, message: 'Too many attempts. Wait a while and try again.' });
		}
		// Counted before the slow password check, so guesses sent all at once can't slip past the limits
		addressFailures.fail(address);
		accountFailures.fail(username);
		// At the limit (or already locked out once), counting this attempt
		const atLimit = () => !accountFailures.allowed(username) || accountLockouts.struck(username);
		const wasAtLimit = atLimit();
		const user = findUserByUsername(username);
		// Always runs a full password check, so a wrong username answers as slowly as a wrong password
		const ok = await verifyPasswordOrDummy(user?.passwordHash ?? null, password);
		if (!user || !ok) {
			// Lock the account, doubling each time (unless a right password cleared it meanwhile)
			if (wasAtLimit && atLimit()) accountLockouts.strike(username);
			return fail(400, { username, message: 'Wrong username or password.' });
		}
		addressFailures.refund(address);
		accountFailures.clear(username);
		accountLockouts.clear(username);
		const secure = url.protocol === 'https:';
		const token = generateSessionToken();
		const session = createSession(token, user.id);
		setSessionCookie(cookies, token, session.expiresAt, secure);
		rememberDevice(cookies, username, secure);
		redirect(303, safeRedirectTarget(url.searchParams.get('next'), url.origin));
	}
};
