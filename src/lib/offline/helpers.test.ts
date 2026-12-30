import { describe, expect, it, vi } from 'vitest';
import {
	entryFromForm,
	searchCatalog,
	syncNotice,
	syncQueue,
	todayLocal,
	unsavedNote,
	unsavedParts,
	type CatalogItem,
	type QueuedLog
} from './helpers';

// The phone's storage, for the tests of the sender in runtime.svelte.ts
const stored = new Map<string, QueuedLog>();
vi.mock('./store', () => ({
	storageAvailable: () => true,
	listQueue: async () => [...stored.values()],
	removeFromQueue: async (id: string) => void stored.delete(id),
	addToQueue: async (e: QueuedLog) => void stored.set(e.id, e),
	dropOthersQueue: async () => {},
	getCatalogMeta: async () => null,
	saveCatalog: async () => {},
	clearCatalog: async () => {}
}));

const catalog: CatalogItem[] = [
	{ id: 1, title: 'Lagavulin 16', listId: 1, listName: 'Whiskey' },
	{ id: 2, title: 'The Lagavulin Story', listId: 2, listName: 'Books' },
	{ id: 3, title: 'Amélie', listId: 3, listName: 'Movies' },
	{ id: 4, title: 'Alien', listId: 3, listName: 'Movies' }
];

describe('searchCatalog', () => {
	it('matches every word against title and list name, titles starting with the text first', () => {
		expect(searchCatalog(catalog, 'lagavulin').map((i) => i.id)).toEqual([1, 2]);
		expect(searchCatalog(catalog, 'movies al').map((i) => i.id)).toEqual([4]);
		expect(searchCatalog(catalog, '  ')).toEqual([]);
		expect(searchCatalog(catalog, 'zzz')).toEqual([]);
	});
	it('ignores accents and case', () => {
		expect(searchCatalog(catalog, 'AMELIE').map((i) => i.id)).toEqual([3]);
	});
	it('caps the number of hits', () => {
		expect(searchCatalog(catalog, 'a', 2)).toHaveLength(2);
	});
});

describe('entryFromForm', () => {
	const form = (o: Record<string, string>) => {
		const f = new FormData();
		for (const [k, v] of Object.entries(o)) f.set(k, v);
		return f;
	};
	it('reads the log form fields', () => {
		expect(
			entryFromForm(
				form({
					log_date: '2026-10-01',
					log_rating: '7',
					log_notes: ' great ',
					log_location: 'Home',
					lf_price_paid: '12,5'
				})
			)
		).toEqual({
			date: '2026-10-01',
			rating: 7,
			notes: 'great',
			location: 'Home',
			custom: { lf_price_paid: ['12,5'] }
		});
	});
	it('falls back to today, and leaves empty fields out', () => {
		expect(entryFromForm(form({ log_date: 'nope', log_rating: '' }), '2026-01-02')).toEqual({
			date: '2026-01-02',
			rating: null,
			notes: null,
			location: null
		});
	});
	it('keeps the rating between 1 and 10', () => {
		expect(entryFromForm(form({ log_rating: '99' })).rating).toBe(10);
	});
	it("keeps the list's own log fields, with every value of a pick-several one", () => {
		const f = form({ lf_nose: ' Smoke ', lf_palate: '  ', cf_region: 'Islay' });
		f.append('lf_serve', 'Neat');
		f.append('lf_serve', 'Water');
		f.append('lf_photo', new File(['x'], 'a.jpg'));
		expect(entryFromForm(f).custom).toEqual({ lf_nose: ['Smoke'], lf_serve: ['Neat', 'Water'] });
		expect(entryFromForm(new FormData())).not.toHaveProperty('custom');
	});
});

describe('unsavedParts', () => {
	it('lists what a log form has that is not kept offline', () => {
		const f = new FormData();
		f.set('log_season', '1');
		f.set('log_external', '{"setlist":{}}');
		f.append('logimg_files', new File(['x'], 'a.jpg'));
		expect(unsavedParts(f)).toEqual(['photos', 'the episode', 'the setlist']);
		expect(unsavedNote(unsavedParts(f))).toBe(
			" Photos, the episode and the setlist can't be saved offline, so add them later."
		);
		expect(unsavedParts(new FormData())).toEqual([]);
		expect(unsavedNote([])).toBe('');
	});
});

it('todayLocal uses the phone calendar day', () => {
	expect(todayLocal(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
});

const q = (id: string, createdAt: number): QueuedLog => ({
	id,
	userId: 1,
	createdAt,
	itemId: 1,
	label: 'x',
	listName: null,
	date: '2026-10-01',
	rating: null,
	notes: null,
	location: null
});

function run(entries: QueuedLog[], statuses: Record<string, number | 'network'>) {
	const left = new Map(entries.map((e) => [e.id, e]));
	const order: string[] = [];
	const result = syncQueue({
		list: async () => [...left.values()],
		remove: async (id) => void left.delete(id),
		send: async (e) => {
			order.push(e.id);
			const s = statuses[e.id] ?? 200;
			if (s === 'network') throw new TypeError('Failed to fetch');
			return s;
		}
	});
	return { result, left, order };
}

describe('syncQueue', () => {
	it('sends oldest first and removes what was sent', async () => {
		const r = run([q('b', 2), q('a', 1)], {});
		const res = await r.result;
		expect(r.order).toEqual(['a', 'b']);
		expect(res).toMatchObject({ sent: 2, waiting: 0, signIn: 0 });
		expect(r.left.size).toBe(0);
		expect(syncNotice(res)).toEqual({ tone: 'ok', text: 'Sent 2 logs saved offline.' });
	});
	it('keeps everything when the server cannot be reached', async () => {
		const r = run([q('a', 1), q('b', 2)], { a: 'network' });
		const res = await r.result;
		expect(res).toMatchObject({ sent: 0, waiting: 2 });
		expect(r.left.size).toBe(2);
		expect(syncNotice(res)).toBeNull();
	});
	it('keeps the queue and asks to sign in on a 401', async () => {
		const r = run([q('a', 1), q('b', 2), q('c', 3)], { b: 401 });
		const res = await r.result;
		expect(res).toMatchObject({ sent: 1, signIn: 2, waiting: 2 });
		expect([...r.left.keys()]).toEqual(['b', 'c']);
		expect(syncNotice(res)).toEqual({ tone: 'warn', text: 'Sign in to send 2 waiting logs', signIn: true });
	});
	it('drops entries whose item is gone or access was lost, and carries on', async () => {
		const r = run([q('a', 1), q('b', 2), q('c', 3)], { a: 404, b: 403 });
		const res = await r.result;
		expect(res).toMatchObject({ sent: 1, waiting: 0 });
		expect(res.dropped.map((d) => d.entry.id)).toEqual(['a', 'b']);
		expect(r.left.size).toBe(0);
		expect(syncNotice(res)?.text).toBe(
			"Sent 1 log saved offline. 2 logs saved offline couldn't be sent: the item is gone or isn't shared with you any more. Not sent: x (2026-10-01), x (2026-10-01)."
		);
	});
	it('keeps entries on a server error and stops', async () => {
		const r = run([q('a', 1), q('b', 2)], { a: 500 });
		const res = await r.result;
		expect(r.order).toEqual(['a']);
		expect(res).toMatchObject({ sent: 0, waiting: 2, signIn: 0 });
	});
	it('says nothing when there was nothing to send', async () => {
		expect(syncNotice(await run([], {}).result)).toBeNull();
	});
	it('names what was not sent', async () => {
		const r = run(
			[
				{ ...q('a', 1), label: 'Lagavulin 16' },
				{ ...q('b', 2), label: 'Heat', date: '2026-10-02' }
			],
			{ a: 404, b: 400 }
		);
		expect(syncNotice(await r.result)?.text).toContain(
			'Not sent: Lagavulin 16 (2026-10-01), Heat (2026-10-02).'
		);
	});
	it('keeps a long list of names short', async () => {
		const entries = Array.from({ length: 9 }, (_, i) => ({ ...q(`e${i}`, i), label: 'y'.repeat(300) }));
		const r = run(entries, Object.fromEntries(entries.map((e) => [e.id, 404])));
		const text = syncNotice(await r.result)!.text;
		expect(text).toContain('and 4 more.');
		expect(text.length).toBeLessThan(600);
	});
	it('still names what was not sent when the person has to sign in', async () => {
		const r = run([{ ...q('a', 1), label: 'Heat' }, q('b', 2)], { a: 404, b: 401 });
		const notice = syncNotice(await r.result);
		expect(notice).toMatchObject({ tone: 'warn', signIn: true });
		expect(notice?.text).toContain('Not sent: Heat (2026-10-01).');
		expect(notice?.text).toMatch(/Sign in to send 1 waiting log$/);
	});
});

describe('sendWaiting', () => {
	async function sender(respond: (body: Record<string, unknown>) => Promise<number> | number) {
		const runtime = await import('./runtime.svelte');
		stored.clear();
		runtime.offlineUi.notice = null;
		runtime.setOfflineUser(1);
		vi.stubGlobal('navigator', { onLine: true });
		vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => ({
			status: await respond(JSON.parse(init.body))
		}));
		return runtime;
	}

	it("sends the list's own fields, and an entry saved without any still sends", async () => {
		const bodies: Record<string, unknown>[] = [];
		const runtime = await sender((b) => (bodies.push(b), 200));
		stored.set('a', { ...q('a', 1), custom: { lf_serve: ['Neat', 'Water'] } });
		stored.set('b', q('b', 2));
		await runtime.sendWaiting();
		expect(bodies[0].custom).toEqual({ lf_serve: ['Neat', 'Water'] });
		expect(bodies[1]).not.toHaveProperty('custom');
		expect(stored.size).toBe(0);
		vi.unstubAllGlobals();
	});

	it('still sends the price of an entry queued by an older version', async () => {
		const bodies: Record<string, unknown>[] = [];
		const runtime = await sender((b) => (bodies.push(b), 200));
		stored.set('a', { ...q('a', 1), price: 12.5 });
		await runtime.sendWaiting();
		expect(bodies[0].price).toBe(12.5);
		vi.unstubAllGlobals();
	});

	it('makes a second caller wait for the send that is already going', async () => {
		let answer: (status: number) => void = () => {};
		let posts = 0;
		const runtime = await sender(() => new Promise<number>((r) => (posts++, (answer = r))));
		stored.set('a', q('a', 1));
		const first = runtime.sendWaiting();
		let done = false;
		const second = runtime.sendWaiting().then(() => (done = true));
		await vi.waitFor(() => expect(posts).toBe(1));
		await new Promise((r) => setTimeout(r, 10));
		expect(done).toBe(false);
		answer(200);
		await Promise.all([first, second]);
		expect(posts).toBe(1);
		expect(stored.size).toBe(0);
		vi.unstubAllGlobals();
	});

	it('keeps the names of refused logs when a later send goes well, until the notice is dismissed', async () => {
		let status = 404;
		const runtime = await sender(() => status);
		stored.set('a', { ...q('a', 1), label: 'Heat' });
		await runtime.sendWaiting();
		status = 200;
		stored.set('b', q('b', 2));
		await runtime.sendWaiting();
		expect(runtime.offlineUi.notice).toMatchObject({ tone: 'warn' });
		expect(runtime.offlineUi.notice?.text).toContain('Sent 1 log');
		expect(runtime.offlineUi.notice?.text).toContain('Heat (2026-10-01)');
		runtime.offlineUi.notice = null;
		stored.set('c', q('c', 3));
		await runtime.sendWaiting();
		expect(runtime.offlineUi.notice).toEqual({ tone: 'ok', text: 'Sent 1 log saved offline.' });
		vi.unstubAllGlobals();
	});
});
