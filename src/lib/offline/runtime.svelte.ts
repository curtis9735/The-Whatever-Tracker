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
let inFlight: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Tells the sender who is signed in (waiting logs of anyone else are never sent) */
export function setOfflineUser(userId: number | null) {
	// A notice naming one person's logs is not for the next one
	if (who !== null && userId !== null && userId !== who) offlineUi.notice = null;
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

/**
 * Sends everything waiting for the signed-in person, if the phone is online. While a send is going,
 * every caller gets that same one, so what they do next happens after it has finished.
 */
export function sendWaiting(): Promise<void> {
	if (inFlight) return inFlight;
	if (who === null || !storageAvailable() || !navigator.onLine) return Promise.resolve();
	inFlight = send(who).finally(() => (inFlight = null));
	return inFlight;
}

async function send(me: number) {
	try {
		const result = await syncQueue({
			list: async () => (await listQueue()).filter((e) => e.userId === me),
			remove: removeFromQueue,
			send: async (entry) => {
				const { id, userId, itemId, newItem, date, rating, notes, location, price, custom } = entry;
				const res = await fetch('/api/offline/logs', {
					method: 'POST',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify({
						id,
						userId,
						itemId,
						newItem,
						date,
						rating,
						notes,
						location,
						price,
						custom
					})
				});
				return res.status;
			}
		});
		if (result.sent || result.dropped.length || result.signIn) {
			// Refused logs still named on screen (not dismissed yet) stay named
			const held = offlineUi.notice?.dropped ?? [];
			offlineUi.notice = syncNotice({ ...result, dropped: [...held, ...result.dropped] });
		}
		offlineUi.waiting = result.waiting;
		// Something is still waiting (no signal, or the server hiccuped): try again in a minute
		clearTimeout(timer);
		if (result.waiting && !result.signIn) timer = setTimeout(() => void sendWaiting(), 60_000);
	} catch {
		/* storage unavailable */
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
