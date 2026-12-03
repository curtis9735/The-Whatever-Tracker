// Date formatting for ISO "YYYY-MM-DD" days. Parsed as local noon so no time zone can shift the day.

const parse = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`);

/** "Oct 20, 2025" (locale-aware) */
export function formatDate(iso: string) {
	return parse(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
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
