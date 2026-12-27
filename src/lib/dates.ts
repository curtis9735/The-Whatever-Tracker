// Date formatting for ISO "YYYY-MM-DD" days. Parsed as local noon so no time zone can shift the day.

const parse = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`);

/** "Oct 20, 2025" (locale-aware) */
export function formatDate(iso: string) {
	return parse(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "Oct 20, 2025" from a timestamp in milliseconds */
export function formatTimestamp(ms: number) {
	return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "Oct 20"; with `year: 'auto'` the year is added when it isn't this one */
export function formatShortDate(iso: string, opts: { year?: 'auto' } = {}) {
	const d = parse(iso);
	const withYear = opts.year === 'auto' && d.getFullYear() !== new Date().getFullYear();
	return d.toLocaleDateString(undefined, {
		month: 'short',
		day: 'numeric',
		...(withYear ? { year: 'numeric' } : {})
	});
}

/** The date as stamped on a logged entry, without punctuation: "Oct 20 2025", or "Oct 20" without the year */
export function formatStampDate(iso: string, year = true) {
	const text = year ? formatDate(iso) : formatShortDate(iso);
	return text.replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();
}

/** "Mon, Oct 20"; with 'auto' the year is added when it isn't this year, 'always' always adds it */
export function formatWeekdayDate(iso: string, opts: { year?: 'auto' | 'always' } = {}) {
	const d = parse(iso);
	const withYear =
		opts.year === 'always' || (opts.year === 'auto' && d.getFullYear() !== new Date().getFullYear());
	return d.toLocaleDateString(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		...(withYear ? { year: 'numeric' } : {})
	});
}

/** How long ago a day was, in whole days: "Today", "3 days ago", "2 weeks ago", "3 months ago" */
export function daysAgoLabel(iso: string, todayIso: string) {
	const days = Math.round((parse(todayIso).getTime() - parse(iso).getTime()) / 86_400_000);
	if (days <= 0) return 'Today';
	if (days === 1) return 'Yesterday';
	if (days < 7) return `${days} days ago`;
	// Weeks run to two months, so it never jumps from "7 weeks" back to "1 month"
	if (days < 60) return days < 14 ? '1 week ago' : `${Math.floor(days / 7)} weeks ago`;
	return `${Math.floor(days / 30)} months ago`;
}
