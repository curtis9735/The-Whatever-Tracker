// Pure helpers for the item page: the comparison card's columns and the merged history

import { roundGap } from '$lib/compare';
import { episodeCode } from '$lib/episodes';
import { formatLength, timeLeft } from '$lib/watching';
import { toDisplay } from '$lib/ratings';
import type { MetadataFact } from '$lib/types';
import type { PageData } from './$types';

export type Member = PageData['members'][number];
export type Watching = NonNullable<Member['watching']>;
type Status = { key: string; label: string };

export type Person = {
	key: string;
	userId: number | null;
	name: string;
	status: string | null;
	rating: number | null;
	favorite: boolean;
	logCount: number;
};

export type HistoryChip = { key: string; label: string };

export type Entry =
	| {
			key: string;
			mine: true;
			name: string;
			date: string;
			id: number;
			log: PageData['logs'][number];
			own: number;
	  }
	| {
			key: string;
			mine: false;
			name: string;
			date: string;
			id: number;
			log: Member['logs'][number];
			own: number;
	  };

export const isUrl = (s: string) => /^https?:\/\//.test(s);

export const statusLabelOf = (statuses: Status[], key: string | null) =>
	key ? (statuses.find((s) => s.key === key)?.label ?? key) : null;

/** One column per person: the viewer first, then everyone else on the list (tracked or not) */
export function buildPeople(
	item: { status: string | null; rating: number | null; favorite: boolean | number },
	ownLogCount: number,
	members: Member[]
): Person[] {
	return [
		{
			key: 'me',
			userId: null,
			name: 'You',
			status: item.status,
			rating: item.rating,
			favorite: !!item.favorite,
			logCount: ownLogCount
		},
		...members.map((m) => ({
			key: String(m.userId),
			userId: m.userId as number | null,
			name: m.name,
			status: m.status,
			rating: m.rating,
			favorite: m.favorite,
			logCount: m.logCount
		}))
	];
}

/** Exactly two people with ratings: how far apart they are, in points out of 10 */
export function ratingGap(people: Person[]) {
	const [a, b] = people;
	if (people.length !== 2 || a.rating === null || b.rating === null) return null;
	return roundGap(Math.abs(toDisplay(a.rating)! - toDisplay(b.rating)!));
}

export function personLine(statuses: Status[], p: Person) {
	const label = statusLabelOf(statuses, p.status);
	if (!label && p.logCount === 0) return 'Not tried yet';
	return [label, `${p.logCount} ${p.logCount === 1 ? 'log' : 'logs'}`].filter(Boolean).join(' · ');
}

export const stillWatching = (w: Watching | null, now: number) =>
	!!w && (w.pausedAt !== null || w.endsAt > now);

export function watchingNow(w: Watching, now: number) {
	const code = w.season !== null && w.episode !== null ? episodeCode(w.season, w.episode) : null;
	const when = w.pausedAt !== null ? 'Paused' : `${formatLength(timeLeft(w, now))} left`;
	return ['Watching now', code, when].filter(Boolean).join(' · ');
}

export function watchedLine(m: Member) {
	const n = m.episodesWatched;
	const upTo = m.furthest ? ` · up to ${episodeCode(m.furthest.season, m.furthest.episode)}` : '';
	return `Watched ${n} ${n === 1 ? 'episode' : 'episodes'}${upTo}`;
}

/** Members worth a line under the comparison: watching now, episodes watched, or plays */
export function selectExtras(members: Member[], tracked: boolean, now: number) {
	return members.filter(
		(m) => stillWatching(m.watching, now) || (tracked && m.episodesWatched > 0) || m.plays > 0
	);
}

/** History filter chips: everyone | me | <userId> */
export function buildHistoryChips(members: Member[]): HistoryChip[] {
	return [
		{ key: 'everyone', label: 'Everyone' },
		{ key: 'me', label: 'You' },
		...members.filter((m) => m.logs.length).map((m) => ({ key: String(m.userId), label: m.name }))
	];
}

export function resolveHistoryFilter(chips: HistoryChip[], param: string) {
	return chips.some((c) => c.key === param) ? param : 'everyone';
}

/** The viewer's logs and everyone else's, newest first (same day: latest added first) */
export function buildEntries(
	logs: PageData['logs'],
	members: Member[],
	shared: boolean,
	filter: string
): Entry[] {
	const all: Entry[] = [];
	if (!shared || filter === 'everyone' || filter === 'me') {
		logs.forEach((log, own) =>
			all.push({ key: `me-${log.id}`, mine: true, name: 'You', date: log.date, id: log.id, log, own })
		);
	}
	if (shared && filter !== 'me') {
		for (const m of members) {
			if (filter !== 'everyone' && filter !== String(m.userId)) continue;
			for (const log of m.logs) {
				all.push({
					key: `${m.userId}-${log.id}`,
					mine: false,
					name: m.name,
					date: log.date,
					id: log.id,
					log,
					own: -1
				});
			}
		}
	}
	return all.sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
}

export function cappedHints(members: Member[], filter: string) {
	return members
		.filter((m) => m.logCount > m.logs.length)
		.filter((m) => filter === 'everyone' || filter === String(m.userId))
		.map((m) => `${m.name}: the latest ${m.logs.length} of ${m.logCount}.`);
}

/** What the item's stored metadata holds */
export type ItemMeta = {
	genres?: string[];
	providerDescription?: string | null;
	facts?: MetadataFact[];
	url?: string;
	year?: string;
} | null;
