import { fail, redirect } from '@sveltejs/kit';
import { formString, formText } from '$lib/server/forms';
import { createFirstAdmin } from '$lib/server/services/users';
import {
	addressFailures,
	checkSetupCode,
	clientAddress,
	clearSetupCode,
	createSession,
	generateSessionToken,
	hashPassword,
	normalizeUsername,
	rememberDevice,
	setSessionCookie,
	userCount,
	validatePassword,
	validateUsername
} from '$lib/server/auth';
import { recovery } from '$lib/server/recovery';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	if (userCount() > 0) {
		// With accounts, /setup only stays open while a RECOVER_ADMIN code is live
		if (recovery.active()) return { recovery: true };
		redirect(303, '/login');
	}
	return { recovery: false };
};

export const actions: Actions = {
	default: async ({ request, cookies, url, getClientAddress }) => {
		if (userCount() > 0) {
			if (!recovery.active()) redirect(303, '/login');
			const rf = await request.formData();
			const rUsername = normalizeUsername(formString(rf, 'username')).slice(0, 64);
			const result = await recovery.attempt({
				code: formString(rf, 'code'),
				username: rUsername,
				password: formString(rf, 'password'),
				confirm: formString(rf, 'confirm'),
				address: clientAddress(getClientAddress)
			});
			if (!result.ok)
				return fail(result.status, {
					username: rUsername,
					displayName: '',
					message: result.message
				});
			redirect(303, '/login?recovered=1');
		}
		const form = await request.formData();
		const code = formString(form, 'code');
		const username = normalizeUsername(formString(form, 'username'));
		const displayName = formText(form, 'displayName') || username;
		const password = formString(form, 'password');
		const confirm = formString(form, 'confirm');
		const keep = { username, displayName };
		const throttleKey = `setup|${clientAddress(getClientAddress)}`;

		if (!addressFailures.allowed(throttleKey)) {
			return fail(429, { ...keep, message: 'Too many attempts. Wait 15 minutes and try again.' });
		}
		if (!checkSetupCode(code)) {
			addressFailures.fail(throttleKey);
			return fail(400, {
				...keep,
				message: 'That setup code is not right. Find it in the container logs (Portainer → container → Logs).'
			});
		}
		const err =
			validateUsername(username) ??
			validatePassword(password) ??
			(password !== confirm ? 'The passwords do not match.' : null);
		if (err) return fail(400, { ...keep, message: err });

		const passwordHash = await hashPassword(password);
		// Check, insert and clear the code in one synchronous transaction, so two simultaneous
		// setups can't both slip past the "no accounts yet" check and make two admins
		const user = createFirstAdmin({ username, displayName, passwordHash }, clearSetupCode);
		if (!user) redirect(303, '/login');
		const token = generateSessionToken();
		const session = createSession(token, user.id);
		setSessionCookie(cookies, token, session.expiresAt, url.protocol === 'https:');
		rememberDevice(cookies, username, url.protocol === 'https:');
		redirect(303, '/onboarding');
	}
};
