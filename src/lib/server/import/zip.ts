import { unzipSync } from 'fflate';
import { ImportError } from './yamtrack';

/** One text file from an upload: a CSV or JSON file, or an entry read out of a ZIP */
export interface InputFile {
	name: string;
	text: string;
}

export interface UploadedBytes {
	name: string;
	bytes: Uint8Array;
}

export const LIMITS = {
	/** One uploaded file (as it arrives): under the server's 25M request limit (BODY_SIZE_LIMIT) */
	upload: 24 * 1024 * 1024,
	/** Everything read out of one ZIP, once unpacked */
	unpacked: 100 * 1024 * 1024,
	/** Entries in one ZIP (counting the ones that are skipped) */
	entries: 5000
};

const WANTED = /\.(csv|json)$/i;
const decoder = new TextDecoder('utf-8');
const slashes = (name: string) => name.replace(/\\/g, '/');

export const tooLargeMessage = (name: string, limit = LIMITS.upload) =>
	`${name} is larger than ${Math.round(limit / 1024 / 1024)} MB.`;

/** The name an entry goes by: its last path part. Entries are only ever held in memory, never saved by name. */
export const baseName = (name: string) => slashes(name).split('/').pop() ?? name;

/** Whether the bytes start like a ZIP file ("PK") */
const looksZipped = (bytes: Uint8Array) => bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b;

/**
 * The CSV and JSON files inside a ZIP. Everything else is skipped without being unpacked. The sizes
 * the ZIP declares are checked before anything is inflated, so a zip bomb is refused outright.
 */
export function readZip(bytes: Uint8Array, limits = LIMITS): InputFile[] {
	let seen = 0;
	let total = 0;
	let raw: Record<string, Uint8Array>;
	try {
		raw = unzipSync(bytes, {
			filter(file) {
				if (++seen > limits.entries) throw new ImportError('That ZIP has too many files.');
				const name = slashes(file.name);
				if (name.endsWith('/') || !WANTED.test(name)) return false;
				// Mac resource forks and hidden files
				if (name.startsWith('__MACOSX/') || name.split('/').some((p) => p.startsWith('._'))) return false;
				total += file.originalSize;
				if (total > limits.unpacked) throw new ImportError('That ZIP is too large once unpacked.');
				return true;
			}
		});
	} catch (e) {
		if (e instanceof ImportError) throw e;
		throw new ImportError('That is not a readable ZIP file.');
	}
	const out: InputFile[] = [];
	let actual = 0;
	for (const [name, data] of Object.entries(raw)) {
		actual += data.length;
		if (actual > limits.unpacked) throw new ImportError('That ZIP is too large once unpacked.');
		out.push({ name: slashes(name), text: decoder.decode(data) });
	}
	return out;
}

/** Turns what was uploaded (ZIPs, CSVs, JSON files) into plain text files */
export function readUploads(files: UploadedBytes[], limits = LIMITS): InputFile[] {
	const out: InputFile[] = [];
	let total = 0;
	for (const f of files) {
		if (f.bytes.length > limits.upload) throw new ImportError(tooLargeMessage(f.name, limits.upload));
		if (looksZipped(f.bytes) || /\.zip$/i.test(f.name)) {
			const entries = readZip(f.bytes, limits);
			total += entries.reduce((n, e) => n + e.text.length, 0);
			out.push(...entries);
		} else if (WANTED.test(f.name)) {
			total += f.bytes.length;
			out.push({ name: f.name, text: decoder.decode(f.bytes) });
		} else {
			throw new ImportError(`${f.name} is not a ZIP, CSV or JSON file.`);
		}
		if (total > limits.unpacked) throw new ImportError('That is too much data for one import.');
	}
	if (!out.length) throw new ImportError('That ZIP has no CSV or JSON files in it.');
	return out;
}
