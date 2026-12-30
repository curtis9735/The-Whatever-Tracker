// The sums and labels of the title-by-title review of an import (Netflix).
import type { KindTotals, ReviewTitle } from '$lib/import/job-types';

/** A kind's totals, counting only the ticked titles */
export function reviewTotals(titles: ReviewTitle[], excluded: { has(key: string): boolean }) {
	const t = {
		items: 0,
		newItems: 0,
		existingItems: 0,
		updatedItems: 0,
		logsAdded: 0,
		logsSkipped: 0,
		episodesAdded: 0,
		episodesSkipped: 0
	} satisfies Partial<KindTotals>;
	for (const r of titles) {
		if (excluded.has(r.key)) continue;
		t.items++;
		if (r.outcome === 'new') t.newItems++;
		else t.existingItems++;
		if (r.outcome === 'updated') t.updatedItems++;
		t.logsAdded += r.logsAdded;
		t.logsSkipped += r.logsSkipped;
		t.episodesAdded += r.episodesAdded;
		t.episodesSkipped += r.episodesSkipped;
	}
	return t;
}

/** What importing a title adds: "3 episodes", "1 log" or "Already here" */
export function addsText(r: ReviewTitle) {
	if (r.outcome === 'unchanged') return 'Already here';
	const count = (v: number, one: string) => `${v.toLocaleString()} ${one}${v === 1 ? '' : 's'}`;
	const parts: string[] = [];
	if (r.episodesAdded) parts.push(count(r.episodesAdded, 'episode'));
	if (r.logsAdded) parts.push(count(r.logsAdded, 'log'));
	// Something changes without a log or episode, such as the status
	return parts.join(', ') || (r.outcome === 'new' ? 'Title only' : 'Status change');
}

const plain = (s: string) =>
	s
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase();

/** The rows whose title, or name in the export, holds the typed text */
export function filterTitles(titles: ReviewTitle[], query: string) {
	const q = plain(query.trim());
	if (!q) return titles;
	return titles.filter((r) => plain(r.title).includes(q) || plain(r.sourceTitle).includes(q));
}
