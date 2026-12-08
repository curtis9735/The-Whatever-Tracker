import { describe, expect, it } from 'vitest';
import { snapshotEntries } from './form-snapshot';

const fd = (pairs: [string, FormDataEntryValue][]) => snapshotEntries(pairs);

describe('snapshotEntries', () => {
	it('is equal for equal values', () => {
		expect(
			fd([
				['a', '1'],
				['b', 'x']
			])
		).toBe(
			fd([
				['a', '1'],
				['b', 'x']
			])
		);
	});

	it('differs when a value changes', () => {
		expect(fd([['a', '1']])).not.toBe(fd([['a', '2']]));
	});

	it('differs when a key, an entry or the order changes', () => {
		expect(fd([['a', '1']])).not.toBe(fd([['b', '1']]));
		expect(fd([['a', '1']])).not.toBe(
			fd([
				['a', '1'],
				['a', '1']
			])
		);
		expect(
			fd([
				['a', '1'],
				['b', '2']
			])
		).not.toBe(
			fd([
				['b', '2'],
				['a', '1']
			])
		);
	});

	it('does not confuse values that join to the same text', () => {
		expect(fd([['a', 'b,c']])).not.toBe(
			fd([
				['a', 'b'],
				['c', '']
			])
		);
	});

	it('compares files by name and size, not identity', () => {
		const a = new File(['hello'], 'one.jpg');
		const same = new File(['hello'], 'one.jpg');
		expect(fd([['f', a]])).toBe(fd([['f', same]]));
		expect(fd([['f', a]])).not.toBe(fd([['f', new File(['hello!'], 'one.jpg')]]));
		expect(fd([['f', a]])).not.toBe(fd([['f', new File(['hello'], 'two.jpg')]]));
	});

	it('treats no file chosen as different from a chosen file', () => {
		const none = new File([], '');
		expect(fd([['f', none]])).not.toBe(fd([['f', new File(['x'], 'p.png')]]));
	});
});
