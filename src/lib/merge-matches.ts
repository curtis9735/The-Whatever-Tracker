import { backupKind } from './kinds';

/**
 * Picks the matches to show from several sources' answers. A backup source comes after the one it backs
 * up, and the sources take turns for the places; each source keeps its own order.
 */
export function mergeMatches<T extends { provider: string }>(
	kinds: string[],
	answers: T[][],
	limit = 8
): T[] {
	const backups = new Set(
		kinds.flatMap((k) => {
			const b = backupKind(k);
			return b && kinds.includes(b) ? [b.split(':')[0]] : [];
		})
	);
	const rank = (list: T[]) => (backups.has(list[0]?.provider) ? 1 : 0);
	const ordered = [...answers].sort((a, b) => rank(a) - rank(b));
	const out: T[] = [];
	for (let i = 0; ordered.some((list) => i < list.length); i++) {
		for (const list of ordered) if (i < list.length) out.push(list[i]);
	}
	return out.slice(0, limit);
}
