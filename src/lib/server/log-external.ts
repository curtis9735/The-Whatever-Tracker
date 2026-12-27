// A log's `external` holds the setlist next to data the edit form knows nothing about (import markers,
// the last.fm track count, the phone's offline id)

type External = Record<string, unknown>;

/**
 * What to store after an edit: the form only ever decides the setlist, everything else stays.
 * `posted` undefined means the form had no say; null means no setlist.
 */
export function mergeSetlist(old: External | null | undefined, posted: External | null | undefined) {
	if (posted === undefined) return undefined;
	const { setlist: _old, ...rest } = old ?? {};
	const setlist = posted?.setlist;
	const merged: External = setlist ? { ...rest, setlist } : rest;
	return Object.keys(merged).length ? merged : null;
}
