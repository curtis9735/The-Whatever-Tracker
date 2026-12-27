import { fail } from '@sveltejs/kit';
import { idOrNull } from '$lib/server/forms';
import { keys } from '$lib/server/settings';
import {
	connectLastfm,
	deleteImportedListening,
	disconnectLastfm,
	getLastfmAccount,
	hasImportedListening,
	lastfmTargetLists,
	LastfmUserError,
	previewDeleteImported,
	readdRemovedAlbums,
	requestSync,
	updateLastfmSettings
} from '$lib/server/services/lastfm-sync';
import {
	connectListenbrainz,
	disconnectListenbrainz,
	getListenbrainzAccount,
	newestPlayUts,
	requestListenbrainzSync,
	updateListenbrainzSettings
} from '$lib/server/services/listenbrainz-sync';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const userId = locals.user!.id;
	const account = getLastfmAccount(userId);
	const lists = lastfmTargetLists(userId);
	const imported = hasImportedListening(userId);
	return {
		lastfmReady: !!keys().lastfmKey,
		isAdmin: locals.user!.isAdmin,
		account,
		listenbrainz: getListenbrainzAccount(userId),
		// The newest play of any source: "after your last play" starts there
		newestPlayUts: newestPlayUts(userId),
		// Listening is stored (also after "Stop syncing"), so it can be deleted
		imported,
		lists
	};
};

const message = (e: unknown) => (e instanceof LastfmUserError ? e.message : null);

export const actions: Actions = {
	connect: async ({ request, locals }) => {
		const form = await request.formData();
		const username = String(form.get('username') ?? '');
		const pick = String(form.get('category') ?? '');
		const categoryId = pick === 'new' ? 'new' : Number(pick);
		if (categoryId !== 'new' && !Number.isInteger(categoryId)) {
			return fail(400, { connectError: 'Pick the list to put albums in.', username });
		}
		try {
			await connectLastfm(locals.user!.id, { username, categoryId });
		} catch (e) {
			const m = message(e);
			if (m) return fail(400, { connectError: m, username });
			throw e;
		}
		return {
			connected: 'Connected. Importing your history: this runs in the background, you can leave this page.'
		};
	},

	save: async ({ request, locals }) => {
		const form = await request.formData();
		const category = idOrNull(form.get('category'));
		const syncEvery = String(form.get('syncEvery') ?? '');
		const journalMode = String(form.get('journalMode') ?? '');
		try {
			updateLastfmSettings(locals.user!.id, {
				categoryId: category ?? undefined,
				syncEvery: syncEvery === 'daily' ? 'daily' : 'hourly',
				journalMode: journalMode === 'hide' || journalMode === 'all' ? journalMode : 'group'
			});
		} catch (e) {
			const m = message(e);
			if (m) return fail(400, { saveError: m });
			throw e;
		}
		return { saved: true };
	},

	sync: async ({ locals }) => {
		const r = requestSync(locals.user!.id);
		return r.started ? { syncStarted: true } : fail(400, { syncError: r.reason ?? "Couldn't start a sync." });
	},

	disconnect: async ({ locals }) => {
		disconnectLastfm(locals.user!.id);
		return { disconnected: 'Stopped syncing. Everything imported so far stays.' };
	},

	// What "Delete imported listening" would remove, for its confirm step. It is a trial run of the whole
	// delete, so it only happens when asked for
	previewDelete: async ({ locals }) => {
		return { deletePreview: previewDeleteImported(locals.user!.id) };
	},

	deleteImported: async ({ locals }) => {
		const r = deleteImportedListening(locals.user!.id);
		return { deleted: r };
	},

	readd: async ({ locals }) => {
		return { readded: readdRemovedAlbums(locals.user!.id) };
	},

	// --- ListenBrainz ---
	lbConnect: async ({ request, locals }) => {
		const form = await request.formData();
		const username = String(form.get('username') ?? '');
		const pick = String(form.get('category') ?? '');
		const categoryId = pick === 'new' ? 'new' : Number(pick);
		const mode = String(form.get('mode') ?? '') === 'all' ? 'all' : 'after';
		if (categoryId !== 'new' && !Number.isInteger(categoryId)) {
			return fail(400, { lbConnectError: 'Pick the list to put albums in.', lbUsername: username });
		}
		try {
			await connectListenbrainz(locals.user!.id, { username, categoryId, mode }, request.signal);
		} catch (e) {
			// Also covers a list that can't be added to any more (a last.fm error)
			const m = message(e);
			if (m) return fail(400, { lbConnectError: m, lbUsername: username });
			throw e;
		}
		return {
			lbConnected: 'Connected. Importing your listens: this runs in the background, you can leave this page.'
		};
	},

	lbSave: async ({ request, locals }) => {
		const category = idOrNull((await request.formData()).get('category'));
		try {
			updateListenbrainzSettings(locals.user!.id, { categoryId: category ?? undefined });
		} catch (e) {
			const m = message(e);
			if (m) return fail(400, { lbSaveError: m });
			throw e;
		}
		return { lbSaved: true };
	},

	lbSync: async ({ locals }) => {
		const r = requestListenbrainzSync(locals.user!.id);
		return r.started
			? { lbSyncStarted: true }
			: fail(400, { lbSyncError: r.reason ?? "Couldn't start a sync." });
	},

	lbDisconnect: async ({ locals }) => {
		disconnectListenbrainz(locals.user!.id);
		return { lbDisconnected: 'Stopped syncing ListenBrainz. Plays already imported stay.' };
	}
};
