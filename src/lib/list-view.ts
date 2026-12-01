/**
 * How a list's items are laid out: cards, rows, one row per show (concert lists only), or everyone's
 * ratings side by side (shared lists only)
 */
export type ListView = 'grid' | 'list' | 'shows' | 'compare';

export const LIST_VIEWS: readonly ListView[] = ['grid', 'list', 'shows', 'compare'];

/** A stored or submitted view name, or null if it isn't one */
export function parseListView(raw: unknown): ListView | null {
	return (LIST_VIEWS as readonly unknown[]).includes(raw) ? (raw as ListView) : null;
}

/** Whether a list can show this view: 'shows' needs a concert list, 'compare' a list others share */
function allowed(view: ListView, concerts: boolean, shared: boolean) {
	return (view !== 'shows' || concerts) && (view !== 'compare' || shared);
}

/** A view that doesn't fit the list (e.g. 'compare' once nobody shares it any more) falls back to the grid */
export function usableView(view: ListView | null, concerts: boolean, shared = false): ListView {
	return view && allowed(view, concerts, shared) ? view : 'grid';
}

/**
 * The view a list opens in: the `view` URL param if it names one, else the person's own default for
 * the list (see usableView for what is allowed on which list).
 */
export function resolveListView(
	param: string | null,
	stored: unknown,
	concerts: boolean,
	shared = false
): ListView {
	const asked = parseListView(param);
	if (asked && allowed(asked, concerts, shared)) return asked;
	return usableView(parseListView(stored), concerts, shared);
}
