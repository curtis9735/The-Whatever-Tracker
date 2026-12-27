// The phone-side half of "log while offline": plain functions with no browser APIs, so they can be tested.

/** A log waiting on the phone to be sent. `label` and `listName` are only for showing it in the waiting list. */
export interface QueuedLog {
	/** Made on the phone; the server keeps it with the log, so sending twice never saves twice */
	id: string;
	/** Whose log it is: it is only ever sent while that same person is signed in */
	userId: number;
	createdAt: number;
	/** An existing item... */
	itemId?: number;
	/** ...or something new, created in this list when the log is sent */
	newItem?: { title: string; categoryId: number };
	label: string;
	listName: string | null;
	/** YYYY-MM-DD */
	date: string;
	/** Whole number out of 10 */
	rating: number | null;
	notes: string | null;
	location: string | null;
	price: number | null;
	/** The list's own log fields, by form name (lf_…); absent on entries saved before these were kept */
	custom?: Record<string, string[]>;
}

/** The phone's copy of a list item: just enough to find it by name */
export interface CatalogItem {
	id: number;
	title: string;
	listId: number;
	listName: string;
}

export interface CatalogList {
	id: number;
	name: string;
	/** The person may add items to it (so "Something new" can go there) */
	canAdd: boolean;
}

export const CATALOG_MAX_AGE = 10 * 60_000;

const fold = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Items whose title or list name contain every word typed, titles starting with the text first */
export function searchCatalog(items: CatalogItem[], query: string, limit = 30): CatalogItem[] {
	const words = fold(query).split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	const q = words.join(' ');
	const hits: { item: CatalogItem; rank: number }[] = [];
	for (const item of items) {
		const title = fold(item.title);
		const hay = `${title} ${fold(item.listName)}`;
		if (!words.every((w) => hay.includes(w))) continue;
		hits.push({ item, rank: title.startsWith(q) ? 0 : title.includes(q) ? 1 : 2 });
	}
	hits.sort((a, b) => a.rank - b.rank || a.item.title.localeCompare(b.item.title));
	return hits.slice(0, limit).map((h) => h.item);
}

/** Today's date on the phone's own clock, as YYYY-MM-DD */
export function todayLocal(now = new Date()) {
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function newEntryId() {
	const c = globalThis.crypto;
	if (c?.randomUUID) return c.randomUUID();
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** The log fields of a form (the same names the log form uses) as a queue entry, minus what it's for */
export function entryFromForm(
	form: FormData,
	today = todayLocal()
): Pick<QueuedLog, 'date' | 'rating' | 'notes' | 'location' | 'price' | 'custom'> {
	const text = (name: string, max: number) => {
		const v = String(form.get(name) ?? '').trim();
		return v ? v.slice(0, max) : null;
	};
	const date = text('log_date', 10);
	const rating = Number(String(form.get('log_rating') ?? '').trim() || NaN);
	const priceText = text('log_price', 20);
	const price = priceText === null ? null : Number(priceText.replace(',', '.'));
	// A pick-several field has one entry per value
	const custom: Record<string, string[]> = {};
	for (const [name, value] of form) {
		if (!name.startsWith('lf_') || typeof value !== 'string' || !value.trim()) continue;
		(custom[name] ??= []).push(value.trim());
	}
	return {
		...(Object.keys(custom).length ? { custom } : {}),
		date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today,
		rating: Number.isFinite(rating) ? Math.min(Math.max(Math.round(rating), 1), 10) : null,
		notes: text('log_notes', 20000),
		location: text('log_location', 300),
		price: price !== null && Number.isFinite(price) ? price : null
	};
}

/** What on a log form can't be kept while offline (photos, an episode, a picked setlist) */
export function unsavedParts(form: FormData): string[] {
	const filled = (name: string) => String(form.get(name) ?? '').trim() !== '';
	const out: string[] = [];
	const photo =
		form.getAll('logimg_files').some((f) => typeof f !== 'string' && f.size > 0) || filled('logimg_url');
	if (photo) out.push('photos');
	if (filled('log_season') || filled('log_episode')) out.push('the episode');
	if (filled('log_external')) out.push('the setlist');
	return out;
}

export function unsavedNote(parts: string[]) {
	if (!parts.length) return '';
	const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
	return ` ${list[0].toUpperCase()}${list.slice(1)} can't be saved offline, so add ${parts.length > 1 ? 'them' : 'it'} later.`;
}

// --- Sending the queue ---------------------------------------------------------------------------

export interface SyncDeps {
	/** The waiting logs of the signed-in person */
	list(): Promise<QueuedLog[]>;
	remove(id: string): Promise<void>;
	/** Resolves with the HTTP status; rejects when the server can't be reached */
	send(entry: QueuedLog): Promise<number>;
}

export interface SyncResult {
	sent: number;
	/** Entries the server refused for good (the item is gone, access lost, or it isn't valid) */
	dropped: { entry: QueuedLog; status: number }[];
	/** Entries still waiting because the person is signed out */
	signIn: number;
	/** Entries still waiting for any reason (including signIn) */
	waiting: number;
}

/**
 * Sends the waiting logs oldest first (so a new item that several logs are for exists by the time the
 * later ones arrive). Stops at the first sign of trouble that a retry could fix: no connection, signed
 * out, or the server failing. Re-sending is safe: the server skips a log it already has.
 */
export async function syncQueue(deps: SyncDeps): Promise<SyncResult> {
	const entries = (await deps.list()).slice().sort((a, b) => a.createdAt - b.createdAt);
	const result: SyncResult = { sent: 0, dropped: [], signIn: 0, waiting: 0 };
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i];
		let status: number;
		try {
			status = await deps.send(entry);
		} catch {
			result.waiting = entries.length - i;
			return result;
		}
		if (status >= 200 && status < 300) {
			await deps.remove(entry.id);
			result.sent++;
		} else if (status === 400 || status === 403 || status === 404) {
			await deps.remove(entry.id);
			result.dropped.push({ entry, status });
		} else {
			result.waiting = entries.length - i;
			if (status === 401) result.signIn = result.waiting;
			return result;
		}
	}
	return result;
}

export interface Notice {
	tone: 'ok' | 'warn';
	text: string;
	signIn?: boolean;
	/** The refused logs this notice names, so a later send doesn't write over them */
	dropped?: SyncResult['dropped'];
}

const logs = (n: number) => `${n} ${n === 1 ? 'log' : 'logs'}`;

const NAMED = 5;
const LABEL_MAX = 60;

/** Which logs were refused, so they can be entered again */
function notSent(dropped: SyncResult['dropped']) {
	const names = dropped.slice(0, NAMED).map(({ entry: { label, date } }) => {
		const short = label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX)}…` : label;
		return `${short} (${date})`;
	});
	const more = dropped.length - names.length;
	return `Not sent: ${names.join(', ')}${more ? ` and ${more} more` : ''}.`;
}

/** What to tell the person after a send, or null when nothing happened */
export function syncNotice(r: SyncResult): Notice | null {
	const parts: string[] = [];
	if (r.sent) parts.push(`Sent ${logs(r.sent)} saved offline.`);
	if (r.dropped.length) {
		const gone = r.dropped.filter((d) => d.status !== 400).length;
		const n = r.dropped.length;
		parts.push(
			gone === n
				? `${logs(n)} saved offline couldn't be sent: the item is gone or isn't shared with you any more.`
				: `${logs(n)} saved offline couldn't be sent, because the item is gone or something in the log wasn't valid.`,
			notSent(r.dropped)
		);
	}
	const named = r.dropped.length ? { dropped: r.dropped } : {};
	if (r.signIn) {
		// Last, because the "Sign in" link follows it. What was refused is still said first.
		const ask = `Sign in to send ${r.signIn} waiting ${r.signIn === 1 ? 'log' : 'logs'}`;
		return {
			tone: 'warn',
			text: r.dropped.length ? `${parts.join(' ')} ${ask}` : ask,
			signIn: true,
			...named
		};
	}
	if (!parts.length) return null;
	return { tone: r.dropped.length ? 'warn' : 'ok', text: parts.join(' '), ...named };
}
