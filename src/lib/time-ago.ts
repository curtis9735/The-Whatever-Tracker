/** "just now", "12 min ago", "3 h ago", "2 d ago" */
export function ago(ms: number, now = Date.now()): string {
	const min = Math.max(0, Math.round((now - ms) / 60_000));
	if (min < 1) return 'just now';
	if (min < 60) return `${min} min ago`;
	if (min < 60 * 24) return `${Math.round(min / 60)} h ago`;
	return `${Math.round(min / 1440)} d ago`;
}

/** "5 min ago", or the date once it is more than two days old */
export function eventTime(ms: number, now = Date.now()): string {
	return now - ms < 2 * 86_400_000
		? ago(ms, now)
		: new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });
}
