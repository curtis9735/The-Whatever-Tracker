import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { IncomingMessage } from 'node:http';

/** Eight 16-bit groups of an IPv6 address (embedded IPv4 tails included), or null if it can't be read */
function ipv6Groups(ip: string): number[] | null {
	let s = ip.split('%')[0].toLowerCase();
	const tail = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
	if (tail) {
		const [a, b, c, d] = tail[2].split('.').map(Number);
		if ([a, b, c, d].some((n) => n > 255)) return null;
		s = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const halves = s.split('::');
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(':') : [];
	const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
	const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
	if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
	const groups = [...head, ...Array<string>(fill).fill('0'), ...rest].map((g) => parseInt(g, 16));
	return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
		? groups
		: null;
}

/** True for addresses a server-side fetch must never reach (LAN, loopback, link-local, metadata...). */
export function isPrivateAddress(address: string): boolean {
	let ip = address;
	if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
	const v4mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
	if (v4mapped) ip = v4mapped[1];

	if (net.isIPv4(ip)) {
		const [a, b, c] = ip.split('.').map(Number);
		return (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 100 && b >= 64 && b <= 127) || // CGNAT
			(a === 169 && b === 254) || // link-local / cloud metadata
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 192 && b === 0 && (c === 0 || c === 2)) || // protocol assignments, TEST-NET-1
			(a === 198 && (b === 18 || b === 19)) ||
			a >= 224 // multicast + reserved
		);
	}
	if (net.isIPv6(ip)) {
		const g = ipv6Groups(ip);
		if (!g) return true;
		return (
			g.slice(0, 5).every((x) => x === 0) || // ::, ::1, IPv4-compatible ::a.b.c.d, mapped ::ffff:x
			(g[0] & 0xfe00) === 0xfc00 || // fc00::/7 unique local
			(g[0] & 0xffc0) === 0xfe80 || // fe80::/10 link-local
			(g[0] & 0xffc0) === 0xfec0 || // fec0::/10 site-local
			(g[0] & 0xff00) === 0xff00 || // multicast
			g[0] === 0x2002 || // 6to4 (embeds an IPv4 address)
			(g[0] === 0x2001 && g[1] === 0) || // Teredo
			(g[0] === 0x64 && g[1] === 0xff9b) // NAT64
		);
	}
	return true; // not an IP at all: refuse
}

export class UnsafeUrlError extends Error {}

const PRIVATE_MESSAGE = 'Links to private network addresses cannot be copied.';

type Lookup = typeof dnsPromises.lookup;

/** Throws unless the URL is http(s) and every address its host resolves to is public. */
export async function assertPublicUrl(
	raw: string,
	lookup: Lookup = dnsPromises.lookup,
	isPrivate: (address: string) => boolean = isPrivateAddress
): Promise<URL> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new UnsafeUrlError('That is not a valid link.');
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new UnsafeUrlError('Only http:// and https:// links are supported.');
	}
	if (url.username || url.password) throw new UnsafeUrlError('Links with credentials are not allowed.');

	const host = url.hostname.replace(/^\[|\]$/g, '');
	if (net.isIP(host)) {
		if (isPrivate(host)) throw new UnsafeUrlError(PRIVATE_MESSAGE);
		return url;
	}
	if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
		throw new UnsafeUrlError(PRIVATE_MESSAGE);
	}
	let addrs: { address: string }[];
	try {
		addrs = await lookup(host, { all: true });
	} catch {
		throw new UnsafeUrlError(`Could not resolve ${host}.`);
	}
	if (!addrs.length || addrs.some((a) => isPrivate(a.address))) {
		throw new UnsafeUrlError(PRIVATE_MESSAGE);
	}
	return url;
}

type LookupCallback = (
	err: NodeJS.ErrnoException | null,
	address?: string | dns.LookupAddress[],
	family?: number
) => void;

/**
 * A `lookup` for http(s).request that resolves the host itself, refuses if ANY returned address is
 * private, and hands the socket the checked addresses. The check therefore happens at connect time, on
 * the very answer the connection uses, so a host that answers differently the second time (DNS
 * rebinding) can't slip a private address past an earlier check.
 */
export function createPinnedLookup(
	lookup: Lookup = dnsPromises.lookup,
	isPrivate: (address: string) => boolean = isPrivateAddress
) {
	return (hostname: string, options: dns.LookupOptions | number | undefined, callback: LookupCallback) => {
		const opts: dns.LookupOptions = typeof options === 'object' && options ? options : {};
		void (async () => {
			let addrs: dns.LookupAddress[];
			try {
				addrs = (await lookup(hostname, { ...opts, all: true })) as dns.LookupAddress[];
			} catch (e) {
				return callback(e as NodeJS.ErrnoException);
			}
			if (!addrs.length || addrs.some((a) => isPrivate(a.address))) {
				return callback(new UnsafeUrlError(PRIVATE_MESSAGE) as NodeJS.ErrnoException);
			}
			if (opts.all) callback(null, addrs);
			else callback(null, addrs[0].address, addrs[0].family);
		})();
	};
}

export const MAX_REMOTE_IMAGE_BYTES = 20 * 1024 * 1024;

export interface FetchImageOptions {
	userAgent: string;
	maxBytes?: number;
	timeoutMs?: number;
	maxRedirects?: number;
	/** Test hooks: a stand-in resolver and address check (production uses DNS and isPrivateAddress) */
	lookup?: Lookup;
	isPrivate?: (address: string) => boolean;
}

function requestOnce(
	url: URL,
	opts: { userAgent: string; signal: AbortSignal; lookup: ReturnType<typeof createPinnedLookup> }
): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const mod = url.protocol === 'https:' ? https : http;
		const host = url.hostname.replace(/^\[|\]$/g, '');
		const req = mod.request(
			{
				protocol: url.protocol,
				hostname: host,
				port: url.port || undefined,
				path: `${url.pathname}${url.search}`,
				method: 'GET',
				agent: false,
				signal: opts.signal,
				lookup: opts.lookup as never,
				// Certificates are checked against the name in the link
				...(url.protocol === 'https:' && !net.isIP(host) ? { servername: host } : {}),
				headers: { 'User-Agent': opts.userAgent, Accept: 'image/*', 'Accept-Encoding': 'identity' }
			},
			resolve
		);
		req.on('error', reject);
		req.end();
	});
}

/**
 * Downloads an image from a public URL: manual redirects (each hop re-checked), connections pinned to
 * addresses checked at connect time, a size cap and a timeout.
 */
export async function fetchPublicImage(raw: string, opts: FetchImageOptions): Promise<Buffer> {
	const maxBytes = opts.maxBytes ?? MAX_REMOTE_IMAGE_BYTES;
	const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
	const pinned = createPinnedLookup(opts.lookup, opts.isPrivate);
	let current = raw;
	for (let hop = 0; hop <= (opts.maxRedirects ?? 3); hop++) {
		const url = await assertPublicUrl(current, opts.lookup, opts.isPrivate);
		const res = await requestOnce(url, { userAgent: opts.userAgent, signal, lookup: pinned });
		try {
			const status = res.statusCode ?? 0;
			if (status >= 300 && status < 400) {
				res.resume();
				const loc = res.headers.location;
				if (!loc) throw new UnsafeUrlError('The link redirected without a destination.');
				current = new URL(loc, url).toString();
				continue;
			}
			if (status < 200 || status >= 300) {
				throw new UnsafeUrlError(`The image link returned HTTP ${status}.`);
			}
			const type = res.headers['content-type'] || '';
			if (type && !type.startsWith('image/') && !type.startsWith('application/octet-stream')) {
				throw new UnsafeUrlError('That link does not point to an image.');
			}
			const declared = Number(res.headers['content-length'] || 0);
			if (declared > maxBytes) throw new UnsafeUrlError('That image is larger than 20 MB.');

			const chunks: Buffer[] = [];
			let total = 0;
			for await (const chunk of res as AsyncIterable<Buffer>) {
				total += chunk.byteLength;
				if (total > maxBytes) throw new UnsafeUrlError('That image is larger than 20 MB.');
				chunks.push(chunk);
			}
			return Buffer.concat(chunks);
		} finally {
			res.destroy();
		}
	}
	throw new UnsafeUrlError('The image link redirected too many times.');
}
