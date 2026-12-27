import { error, fail } from '@sveltejs/kit';
import {
	createSession,
	generateSessionToken,
	hashPassword,
	invalidateUserSessions,
	passwordCheckFailures,
	setSessionCookie,
	validatePassword,
	verifyPassword
} from '$lib/server/auth';
import { getIntegration, integrationsView, runIntegrationTest } from '$lib/server/integrations';
import {
	credentialKeysFor,
	credentialSource,
	keys as providerKeys,
	saveCredentials,
	type CredentialKey
} from '$lib/server/settings';
import { getLastfmAccount, kickLastfm, resetLastfmAuthErrors } from '$lib/server/services/lastfm-sync';
import { getListenbrainzAccount } from '$lib/server/services/listenbrainz-sync';
import {
	disablePlex,
	enablePlex,
	plexView,
	PlexUserError,
	setMusicPlays,
	setPlexUsername,
	setPlexVia
} from '$lib/server/services/plex';
import { formString, formText, todayIso } from '$lib/server/forms';
import { getUserById, setDisplayName, setPasswordHash } from '$lib/server/services/users';
import { listBackups } from '$lib/server/backup';
import { APP_VERSION, cfg } from '$lib/server/config';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const isAdmin = locals.user!.isAdmin;
	// Year in review card (phones): in January the year just finished, otherwise this year so far
	const today = todayIso();
	const thisYear = Number(today.slice(0, 4));
	const finished = today.slice(5, 7) === '01';
	return {
		review: { year: finished ? thisYear - 1 : thisYear, finished },
		integrations: integrationsView(isAdmin),
		version: APP_VERSION,
		backups: isAdmin ? listBackups().map((b) => ({ ...b, modified: b.modified.toISOString() })) : [],
		dataDir: isAdmin ? cfg().dataDir : null,
		// The "Your listening" card: the person's own connection only
		lastfm: { ready: !!providerKeys().lastfmKey, account: getLastfmAccount(locals.user!.id) },
		listenbrainz: getListenbrainzAccount(locals.user!.id),
		// The "Your Plex" card: the person's own webhook address, Plex username and recent events
		plex: (() => {
			const { token, ...v } = plexView(locals.user!.id);
			return {
				...v,
				tmdbReady: !!providerKeys().tmdbKey,
				webhookUrl: token ? `${url.origin}/api/plex/webhook/${token}` : null
			};
		})()
	};
};

function adminIntegration(locals: App.Locals, id: string) {
	if (!locals.user?.isAdmin) error(403, 'Only admins can change API keys');
	const integration = getIntegration(id);
	const keys = credentialKeysFor(id);
	if (!integration || !keys.length) error(404, 'Unknown integration');
	return { integration, keys };
}

export const actions: Actions = {
	/** The Plex username and the "plays come in through" choice, saved together. */
	plexSettings: async ({ request, locals }) => {
		const form = await request.formData();
		const name = String(form.get('plexUsername') ?? '');
		const hasVia = form.has('via');
		const raw = String(form.get('via') ?? '');
		const via = /^\d+$/.test(raw) ? Number(raw) : null;
		try {
			if (hasVia) setPlexVia(locals.user!.id, via);
			setPlexUsername(locals.user!.id, name);
			if (form.has('musicPlaysShown')) setMusicPlays(locals.user!.id, form.get('musicPlays') === 'on');
		} catch (e) {
			if (e instanceof PlexUserError) return fail(400, { plexSettingsError: e.message });
			throw e;
		}
		return { plexSettingsSaved: 'Plex settings saved.' };
	},

	plexOn: async ({ locals }) => {
		enablePlex(locals.user!.id);
		return { plexSaved: 'Webhook on. Paste the address into Plex.' };
	},

	plexRegenerate: async ({ locals }) => {
		enablePlex(locals.user!.id, true);
		return { plexSaved: 'New address made. The old one no longer works, so paste this one into Plex.' };
	},

	plexOff: async ({ locals }) => {
		disablePlex(locals.user!.id);
		return { plexSaved: 'Webhook off.' };
	},

	profile: async ({ request, locals }) => {
		const displayName = formText(await request.formData(), 'displayName', 60);
		if (!displayName) return fail(400, { profileMessage: 'Display name cannot be empty.' });
		setDisplayName(locals.user!.id, displayName);
		return { profileSaved: true };
	},

	password: async ({ request, locals, cookies, url }) => {
		const form = await request.formData();
		const current = formString(form, 'current');
		const next = formString(form, 'next');
		const user = getUserById(locals.user!.id)!;
		// Limited, so someone holding a stolen session can't guess the password to take the account over
		const key = String(user.id);
		if (!passwordCheckFailures.allowed(key)) {
			return fail(429, { passwordMessage: 'Too many attempts. Wait 15 minutes and try again.' });
		}
		// Counted before the slow check, so guesses sent all at once can't slip past the limit
		passwordCheckFailures.fail(key);
		if (!(await verifyPassword(user.passwordHash, current))) {
			return fail(400, { passwordMessage: 'Your current password is not right.' });
		}
		passwordCheckFailures.clear(key);
		const err = validatePassword(next);
		if (err) return fail(400, { passwordMessage: err });
		setPasswordHash(user.id, await hashPassword(next));
		// Sign out everywhere else, keep this device signed in
		invalidateUserSessions(user.id);
		const token = generateSessionToken();
		const session = createSession(token, user.id);
		setSessionCookie(cookies, token, session.expiresAt, url.protocol === 'https:');
		return { passwordSaved: true };
	},

	/** Saves the fields that were filled in, then tests them; a key the source rejects is rolled back. */
	saveIntegration: async ({ request, locals }) => {
		const form = await request.formData();
		const id = formString(form, 'integration');
		const { integration, keys } = adminIntegration(locals, id);

		const changes: Partial<Record<CredentialKey, string>> = {};
		for (const key of keys) {
			const value = formText(form, key);
			if (!value) continue; // blank = keep the current value
			if (value.length > 500 || /\s/.test(value)) {
				return fail(400, {
					integration: id,
					error: 'That does not look like a valid key (no spaces allowed).'
				});
			}
			changes[key] = value;
		}
		if (
			changes.MUSICBRAINZ_CONTACT &&
			!/^(https?:\/\/\S+|[^@\s]+@[^@\s]+\.[^@\s]+)$/.test(changes.MUSICBRAINZ_CONTACT)
		) {
			return fail(400, { integration: id, error: 'Enter an email address or a URL starting with https://.' });
		}
		if (changes.LASTFM_API_KEY && !/^[0-9a-f]{32}$/i.test(changes.LASTFM_API_KEY)) {
			return fail(400, { integration: id, error: 'A last.fm API key is 32 letters and digits.' });
		}
		if (!Object.keys(changes).length) {
			return fail(400, { integration: id, error: 'Type a new value to save.' });
		}

		const previous = saveCredentials(changes, locals.user!.id);
		if (!integration.enabled()) {
			return { integration: id, success: 'Saved. Fill in the remaining field to switch it on.' };
		}
		const result = await runIntegrationTest(id);
		if (result.ok) {
			// A new last.fm key un-pauses accounts the old one stopped, and syncing resumes right away
			if (changes.LASTFM_API_KEY) {
				resetLastfmAuthErrors();
				kickLastfm();
			}
			return { integration: id, success: 'Saved. The connection works.' };
		}
		if (result.code === 'auth') {
			saveCredentials(previous, locals.user!.id);
			return fail(400, { integration: id, error: `${result.message}. Nothing was saved.` });
		}
		return { integration: id, warning: `Saved, but the connection test didn't finish: ${result.message}` };
	},

	testIntegration: async ({ request, locals }) => {
		const id = formString(await request.formData(), 'integration');
		adminIntegration(locals, id);
		const result = await runIntegrationTest(id);
		return result.ok
			? { integration: id, success: 'The connection works.' }
			: fail(400, { integration: id, error: result.message });
	},

	/** Forgets the values saved in the app; the stack's environment variables apply again. */
	clearIntegration: async ({ request, locals }) => {
		const id = formString(await request.formData(), 'integration');
		const { integration, keys } = adminIntegration(locals, id);
		saveCredentials(Object.fromEntries(keys.map((k) => [k, null])), locals.user!.id);
		const fallback = keys.some((k) => credentialSource(k) === 'stack');
		return {
			integration: id,
			success: fallback
				? 'Removed. Using the value set on the server again.'
				: `Removed. ${integration.label} is now switched off.`
		};
	}
};
