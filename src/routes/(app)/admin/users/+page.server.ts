import { error, fail } from '@sveltejs/kit';
import {
	hashPassword,
	accountFailures,
	accountLockouts,
	invalidateUserSessions,
	normalizeUsername,
	validatePassword,
	validateUsername
} from '$lib/server/auth';
import { formBool, formString, formText } from '$lib/server/forms';
import {
	createUser,
	deleteUser,
	findUserByUsername,
	getUserById,
	listUsers,
	setAdmin,
	setPasswordHash
} from '$lib/server/services/users';
import type { Actions, PageServerLoad } from './$types';

function requireAdmin(locals: App.Locals) {
	if (!locals.user?.isAdmin) error(403, 'Only admins can manage accounts');
}

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals);
	return { users: listUsers().map((u) => ({ ...u, createdAt: u.createdAt.toISOString() })) };
};

export const actions: Actions = {
	create: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const username = normalizeUsername(formString(form, 'username'));
		const displayName = formText(form, 'displayName', 60) || username;
		const password = formString(form, 'password');
		const err = validateUsername(username) ?? validatePassword(password);
		if (err) return fail(400, { message: err, username, displayName });
		if (findUserByUsername(username)) {
			return fail(400, { message: 'That username is taken.', username, displayName });
		}
		const created = createUser({
			username,
			displayName,
			passwordHash: await hashPassword(password),
			isAdmin: formBool(form, 'isAdmin')
		});
		if (!created) return fail(400, { message: 'That username is taken.', username, displayName });
		return { created: username };
	},

	reset: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const id = Number(form.get('id'));
		const password = formString(form, 'password');
		const err = validatePassword(password);
		if (err) return fail(400, { message: err });
		const target = getUserById(id);
		if (!target) return fail(404, { message: 'No such user' });
		setPasswordHash(id, await hashPassword(password));
		// A reset also lifts any sign-in lockout on that account
		accountFailures.clear(target.username);
		accountLockouts.clear(target.username);
		// Everyone else's sessions end; when resetting your own password, keep only this one
		if (id !== locals.user!.id) invalidateUserSessions(id);
		else invalidateUserSessions(id, locals.sessionId ?? undefined);
		return { reset: id };
	},

	toggleAdmin: async ({ request, locals }) => {
		requireAdmin(locals);
		const id = Number((await request.formData()).get('id'));
		const user = getUserById(id);
		if (!user) return fail(404, { message: 'No such user' });
		const r = setAdmin(id, !user.isAdmin);
		if (!r.ok) {
			return r.reason === 'last-admin'
				? fail(400, { message: 'There must be at least one admin.' })
				: fail(404, { message: 'No such user' });
		}
	},

	delete: async ({ request, locals }) => {
		requireAdmin(locals);
		const form = await request.formData();
		const id = Number(form.get('id'));
		if (id === locals.user!.id) return fail(400, { message: 'You cannot delete your own account.' });
		const user = getUserById(id);
		if (!user) return fail(404, { message: 'No such user' });
		if (formText(form, 'confirm') !== user.username) {
			return fail(400, { message: `Type ${user.username} to confirm deleting that account.` });
		}
		const r = await deleteUser(id);
		if (!r.ok) {
			return r.reason === 'last-admin'
				? fail(400, { message: 'There must be at least one admin.' })
				: fail(404, { message: 'No such user' });
		}
		return { deleted: r.username };
	}
};
