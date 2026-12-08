/** YYYY-MM-DD of a moment (ms since epoch, or a Date) in the server's time zone */
export function localDay(when: number | Date = Date.now()): string {
	const d = typeof when === 'number' ? new Date(when) : when;
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
