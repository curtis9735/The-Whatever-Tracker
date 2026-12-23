import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { LIMITS, readUploads, readZip } from './zip';
import { ImportError } from './yamtrack';

const zip = (files: Record<string, string>) =>
	zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

describe('readZip', () => {
	it('reads only CSV and JSON entries, by name, in memory', () => {
		const out = readZip(
			zip({
				'diary.csv': 'a,b',
				'lists/x.json': '{}',
				'readme.txt': 'skip me',
				'photo.jpg': 'skip me too',
				'__MACOSX/._diary.csv': 'junk',
				'../../evil.csv': 'x,y'
			})
		);
		expect(out.map((f) => f.name).sort()).toEqual(['../../evil.csv', 'diary.csv', 'lists/x.json']);
		expect(out.find((f) => f.name === 'diary.csv')!.text).toBe('a,b');
	});

	it('refuses a ZIP that is too large once unpacked, before unpacking it', () => {
		const bomb = zip({ 'big.csv': 'a'.repeat(3 * 1024 * 1024) });
		expect(bomb.length).toBeLessThan(100_000);
		expect(() => readZip(bomb, { ...LIMITS, unpacked: 1024 * 1024 })).toThrow(/too large/);
	});

	it('counts what is unpacked across entries', () => {
		const files = zip({ 'a.csv': 'x'.repeat(600), 'b.csv': 'y'.repeat(600) });
		expect(() => readZip(files, { ...LIMITS, unpacked: 1000 })).toThrow(ImportError);
		expect(readZip(files, { ...LIMITS, unpacked: 2000 })).toHaveLength(2);
	});

	it('refuses a ZIP with too many entries, skipped ones included', () => {
		const many = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`f${i}.png`, 'x']));
		expect(() => readZip(zip({ ...many, 'a.csv': 'x' }), { ...LIMITS, entries: 5 })).toThrow(/too many/);
	});

	it('says so when the file is not a ZIP', () => {
		expect(() => readZip(strToU8('PK this is not really a zip'))).toThrow(/not a readable ZIP/);
	});
});

describe('readUploads', () => {
	it('takes ZIPs and loose CSV or JSON files together', () => {
		const out = readUploads([
			{ name: 'export.zip', bytes: zip({ 'diary.csv': 'a' }) },
			{ name: 'ratings.csv', bytes: strToU8('b') }
		]);
		expect(out.map((f) => f.name)).toEqual(['diary.csv', 'ratings.csv']);
	});

	it('refuses other kinds of file and ZIPs with nothing to read', () => {
		expect(() => readUploads([{ name: 'photo.png', bytes: strToU8('x') }])).toThrow(/not a ZIP/);
		expect(() => readUploads([{ name: 'e.zip', bytes: zip({ 'readme.txt': 'x' }) }])).toThrow(
			/no CSV or JSON/
		);
	});

	it('caps one upload below the 25 MB the server accepts, and says the limit', () => {
		expect(LIMITS.upload).toBe(24 * 1024 * 1024);
		const bytes = new Uint8Array(LIMITS.upload + 1);
		expect(() => readUploads([{ name: 'big.csv', bytes }])).toThrow('big.csv is larger than 24 MB.');
	});

	it('caps one upload', () => {
		expect(() => readUploads([{ name: 'a.csv', bytes: strToU8('xxxx') }], { ...LIMITS, upload: 2 })).toThrow(
			/larger than/
		);
	});
});
