// Keeps the phone's copy of the lists fresh and sends waiting logs, whenever the app is open and online.
// Used by the app layout and by the offline quick-log page.
import {
	CATALOG_MAX_AGE,
	syncNotice,
	syncQueue,
	type CatalogItem,
	type CatalogList,
	type Notice,
	type QueuedLog
} from './helpers';
import {
	addToQueue,
	dropOthersQueue,
	getCatalogMeta,
	listQueue,
	removeFromQueue,
	saveCatalog,
	clearCatalog,
	storageAvailable
} from './store';

export const offlineUi = $state<{ online: boolean; waiting: number; notice: Notice | null }>({
	online: true,
	waiting: 0,
	notice: null
});

let who: number | null = null;
let sending = false;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Tells the sender who is signed in (waiting logs of anyone else are never sent) */
export function setOfflineUser(userId: number | null) {
	who = userId;
}

export async function refreshWaiting() {
	if (!storageAvailable()) return;
	try {
		offlineUi.waiting = (await listQueue()).filter((e) => who === null || e.userId === who).length;
	} catch {
		/* storage unavailable: nothing is waiting */
	}
}

export async function queueLog(entry: QueuedLog) {
	await addToQueue(entry);
	await refreshWaiting();
}

export async function discardLog(id: string) {
	await removeFromQueue(id);
	await refreshWaiting();
}

/** Sends everything waiting for the signed-in person, if the phone is online */
export async function sendWaiting() {
	if (sending || who === null || !storageAvailable() || !navigator.onLine) return;
	const me = who;
	sending = true;
	try {
		const result = await syncQueue({
			list: async () => (await listQueue()).filter((e) => e.userId === me),
			remove: removeFromQueue,
			send: async (entry) => {
				const { id, userId, itemId, newItem, date, rating, notes, location, price } = entry;
				const res = await fetch('/api/offline/logs', {
					method: 'POST',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify({ id, userId, itemId, newItem, date, rating, notes, location, price })
				});
				return res.status;
			}
		});
		const notice = syncNotice(result);
		if (notice) offlineUi.notice = notice;
		offlineUi.waiting = result.waiting;
		// Something is still waiting (no signal, or the server hiccuped): try again in a minute
		clearTimeout(timer);
		if (result.waiting && !result.signIn) timer = setTimeout(() => void sendWaiting(), 60_000);
	} catch {
		/* storage unavailable */
	} finally {
		sending = false;
	}
}

/**
 * Copies the signed-in person's list items (titles only) to the phone, if the copy is older than
 * ten minutes, belongs to someone else, or the lists changed (`signature` differs). The copy of a
 * different person is dropped first, along with any logs of theirs still waiting.
 */
export async function refreshCatalog(userId: number, signature: string) {
	if (!storageAvailable() || !navigator.onLine) return;
	try {
		const meta = await getCatalogMeta();
		if (meta && meta.userId !== userId) {
			await clearCatalog();
			await dropOthersQueue(userId);
		} else if (!meta) {
			await dropOthersQueue(userId);
		}
		const fresh =
			meta?.userId === userId &&
			meta.signature === signature &&
			Date.now() - meta.refreshedAt < CATALOG_MAX_AGE;
		if (fresh) return;
		const res = await fetch('/api/offline/catalog', { headers: { accept: 'application/json' } });
		if (!res.ok) return;
		const body = (await res.json()) as { userId: number; items: CatalogItem[]; lists: CatalogList[] };
		if (body.userId !== userId) return;
		await saveCatalog(body.items, { userId, refreshedAt: Date.now(), signature, lists: body.lists });
	} catch {
		/* offline, or the server didn't answer: the old copy stays and the next visit tries again */
	}
}

/** Starts listening to the phone going on and offline; returns the way to stop */
export function watchConnection(onOnline?: () => void) {
	offlineUi.online = navigator.onLine;
	const up = () => {
		offlineUi.online = true;
		void sendWaiting();
		onOnline?.();
	};
	const down = () => (offlineUi.online = false);
	addEventListener('online', up);
	addEventListener('offline', down);
	return () => {
		removeEventListener('online', up);
		removeEventListener('offline', down);
		clearTimeout(timer);
	};
}
