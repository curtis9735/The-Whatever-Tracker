// A comparable picture of a form's current values, for "do you have unsaved changes?" checks.

/** One entry as a string. A chosen file is described by name and size, since File objects are never equal. */
function entryText(v: FormDataEntryValue): string {
	return typeof v === 'string' ? v : `file:${v.name}:${v.size}`;
}

/** Turns form entries into a string that is equal exactly when the values (and their order) are equal. */
export function snapshotEntries(entries: Iterable<[string, FormDataEntryValue]>): string {
	return JSON.stringify([...entries].map(([k, v]) => [k, entryText(v)]));
}

/** The snapshot of a live form (empty string when there is no form yet). */
export function formSnapshot(form: HTMLFormElement | undefined): string {
	return form ? snapshotEntries(new FormData(form)) : '';
}
