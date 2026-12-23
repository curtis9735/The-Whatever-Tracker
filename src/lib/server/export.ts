/** Grouping for the settings export: rows are indexed once, instead of filtered once per item */

/** Rows by key, each group in the rows' own order */
export function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
	const out = new Map<K, T[]>();
	for (const row of rows) {
		const k = key(row);
		const group = out.get(k);
		if (group) group.push(row);
		else out.set(k, [row]);
	}
	return out;
}

/**
 * Each item's photos: its own, and those on its logs. A photo that is on one item and on a log of
 * another is listed under both, and only once under each.
 */
export function imagesByItem<T extends { itemId: number | null; logId: number | null }>(
	images: T[],
	logs: { id: number; itemId: number }[]
): Map<number, T[]> {
	const logItem = new Map(logs.map((l) => [l.id, l.itemId]));
	const out = new Map<number, T[]>();
	const add = (itemId: number, image: T) => {
		const group = out.get(itemId);
		if (group) group.push(image);
		else out.set(itemId, [image]);
	};
	for (const image of images) {
		const onLog = image.logId === null ? undefined : logItem.get(image.logId);
		if (image.itemId !== null) add(image.itemId, image);
		if (onLog !== undefined && onLog !== image.itemId) add(onLog, image);
	}
	return out;
}
