// The phone's own storage for offline logging (IndexedDB). Holds only:
//  - the catalog: item id, title, list id and list name, so an item can be found by name offline
//  - lists: id, name and whether new items may be added, for "Something new"
//  - the queue: logs waiting to be sent
// No notes, photos or ratings of existing items are ever stored here.
import type { CatalogItem, CatalogList, QueuedLog } from './helpers';

const DB_NAME = 'tracker-offline';

export interface CatalogMeta {
	userId: number;
	refreshedAt: number;
	/** What the lists looked like when it was copied (see OfflineSync): a change means "copy again" */
	signature: string;
	lists: CatalogList[];
}

let opened: Promise<IDBDatabase> | null = null;

export function storageAvailable() {
	return typeof indexedDB !== 'undefined';
}

function open(): Promise<IDBDatabase> {
	opened ??= new Promise((resolve, reject) => {
		const req = indexedDB.open(DB_NAME, 1);
		req.onupgradeneeded = () => {
			const db = req.result;
			db.createObjectStore('meta');
			db.createObjectStore('catalog', { keyPath: 'id' });
			db.createObjectStore('queue', { keyPath: 'id' });
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => {
			opened = null;
			reject(req.error);
		};
	});
	return opened;
}

/** Runs `work` in one transaction over `stores`; resolves with its result once the transaction is saved */
async function withStores<T>(
	stores: string[],
	mode: IDBTransactionMode,
	work: (s: Record<string, IDBObjectStore>) => IDBRequest<T> | void
): Promise<T | undefined> {
	const db = await open();
	return new Promise((resolve, reject) => {
		const tx = db.transaction(stores, mode);
		const map = Object.fromEntries(stores.map((name) => [name, tx.objectStore(name)]));
		const req = work(map);
		tx.oncomplete = () => resolve(req ? req.result : undefined);
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error);
	});
}

export async function getCatalogMeta(): Promise<CatalogMeta | null> {
	return ((await withStores<CatalogMeta>(['meta'], 'readonly', (s) => s.meta.get('catalog'))) ??
		null) as CatalogMeta | null;
}

export async function getCatalog(): Promise<CatalogItem[]> {
	return (await withStores<CatalogItem[]>(['catalog'], 'readonly', (s) => s.catalog.getAll())) ?? [];
}

/** Swaps the whole copy for a fresh one */
export async function saveCatalog(items: CatalogItem[], meta: CatalogMeta) {
	await withStores(['meta', 'catalog'], 'readwrite', (s) => {
		s.catalog.clear();
		for (const item of items) s.catalog.put(item);
		s.meta.put(meta, 'catalog');
	});
}

/** Forgets the copy of the lists (waiting logs stay: they are the person's own, not yet sent) */
export async function clearCatalog() {
	await withStores(['meta', 'catalog'], 'readwrite', (s) => {
		s.catalog.clear();
		s.meta.delete('catalog');
	});
}

export async function listQueue(): Promise<QueuedLog[]> {
	const all = (await withStores<QueuedLog[]>(['queue'], 'readonly', (s) => s.queue.getAll())) ?? [];
	return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function addToQueue(entry: QueuedLog) {
	await withStores(['queue'], 'readwrite', (s) => s.queue.put(entry));
}

export async function removeFromQueue(id: string) {
	await withStores(['queue'], 'readwrite', (s) => s.queue.delete(id));
}

/** Drops waiting logs that belong to anyone but `userId` (someone else signed in on this phone) */
export async function dropOthersQueue(userId: number) {
	for (const e of await listQueue()) if (e.userId !== userId) await removeFromQueue(e.id);
}
