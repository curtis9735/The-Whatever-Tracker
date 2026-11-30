/** How a list's items are laid out: cards, rows, or (concert lists only) one row per show */
export type ListView = 'grid' | 'list' | 'shows';

export const LIST_VIEWS: readonly ListView[] = ['grid', 'list', 'shows'];

/** A stored or submitted view name, or null if it isn't one */
export function parseListView(raw: unknown): ListView | null {
	return (LIST_VIEWS as readonly unknown[]).includes(raw) ? (raw as ListView) : null;
}

/** 'shows' only means something on a concert list; anywhere else it falls back to the grid */
export function usableView(view: ListView | null, concerts: boolean): ListView {
	return view === 'shows' && !concerts ? 'grid' : (view ?? 'grid');
}

/**
 * The view a list opens in: the `view` URL param if it names one, else the person's own default for
 * the list (see usableView for what is allowed on which list).
 */
export function resolveListView(param: string | null, stored: unknown, concerts: boolean): ListView {
	const asked = parseListView(param);
	if (asked && (asked !== 'shows' || concerts)) return asked;
	return usableView(parseListView(stored), concerts);
}
