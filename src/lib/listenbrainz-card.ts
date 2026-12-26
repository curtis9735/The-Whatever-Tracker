interface CardState {
	status: 'importing' | 'idle' | 'error';
	error: { code: string } | null;
	backfilled: boolean;
	readBackTo: number | null;
}

/** The first import still has listens to read. A temporary error doesn't end it; an unknown name does. */
export const stillImporting = (a: CardState) => !a.backfilled && a.error?.code !== 'notfound';

/** Stuck on an error (the list one aside, which doesn't stop the reading): nothing is moving */
export const isStuck = (a: CardState) => !!a.error && a.error.code !== 'list';

export function cardBadge(a: CardState) {
	if (isStuck(a)) return 'Needs a look';
	if (a.status === 'importing') return 'Importing';
	return a.error ? 'Needs a list' : 'Up to date';
}

/** The status line while the first import is unfinished; null once it is done */
export function importLine(a: CardState, day: (uts: number) => string) {
	if (a.backfilled) return null;
	if (!stillImporting(a)) return 'Import stopped';
	const reached = a.readBackTo ? `read back to ${day(a.readBackTo)}` : '';
	if (isStuck(a)) return reached ? `Import paused, ${reached}` : 'Import paused';
	return reached ? `Importing… ${reached}` : 'Importing…';
}
