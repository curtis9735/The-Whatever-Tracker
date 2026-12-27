import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	assertPublicUrl,
	createPinnedLookup,
	fetchPublicImage,
	isPrivateAddress,
	UnsafeUrlError
} from './ssrf';

describe('isPrivateAddress', () => {
	it.each([
		'127.0.0.1',
		'10.1.2.3',
		'172.16.0.1',
		'172.31.255.255',
		'192.168.1.20',
		'169.254.169.254',
		'100.64.0.1',
		'0.0.0.0',
		'192.0.0.1',
		'192.0.2.1',
		'224.0.0.1',
		'::1',
		'fd00::1',
		'fe80::1',
		'::ffff:192.168.1.1',
		'2002:c0a8:0101::1',
		'2001:0:4136:e378:8000:63bf:3fff:fdd2',
		'2001::1',
		'fec0::1',
		'feb0::1',
		'::192.168.1.1',
		'::c0a8:101',
		'::7f00:1',
		'not-an-ip'
	])('blocks %s', (ip) => expect(isPrivateAddress(ip)).toBe(true));

	it.each([
		'8.8.8.8',
		'172.32.0.1',
		'151.101.1.69',
		'192.0.77.2',
		'192.0.1.1',
		'2606:4700::6810:85e5',
		'2001:db8::1',
		'2001:4860:4860::8888'
	])('allows %s', (ip) => expect(isPrivateAddress(ip)).toBe(false));
});

describe('assertPublicUrl', () => {
	const lookup = (map: Record<string, string[]>) =>
		(async (host: string) => (map[host] ?? []).map((address) => ({ address, family: 4 }))) as never;

	it('rejects non-http schemes and credentials', async () => {
		await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow(/http/);
		await expect(assertPublicUrl('ftp://example.com/a.jpg')).rejects.toThrow(/http/);
		await expect(assertPublicUrl('https://user:pw@example.com/a.jpg')).rejects.toThrow(/credentials/);
	});

	it('rejects private literals and local names', async () => {
		await expect(assertPublicUrl('http://192.168.1.10/cam.jpg')).rejects.toThrow(/private/);
		await expect(assertPublicUrl('http://[::1]/x.png')).rejects.toThrow(/private/);
		await expect(assertPublicUrl('http://nas.local/x.png')).rejects.toThrow(/private/);
		await expect(assertPublicUrl('http://localhost:5000/x.png')).rejects.toThrow(/private/);
	});

	it('rejects hostnames that resolve to private addresses (DNS rebinding style)', async () => {
		const l = lookup({ 'evil.example': ['93.184.216.34', '10.0.0.5'] });
		await expect(assertPublicUrl('https://evil.example/a.jpg', l)).rejects.toThrow(/private/);
	});

	it('accepts public hosts', async () => {
		const l = lookup({ 'images.example': ['93.184.216.34'] });
		const url = await assertPublicUrl('https://images.example/a.jpg', l);
		expect(url.hostname).toBe('images.example');
	});
});

describe('createPinnedLookup', () => {
	const seq = (...answers: string[][]) => {
		let i = 0;
		return (async () =>
			answers[Math.min(i++, answers.length - 1)].map((address) => ({
				address,
				family: address.includes(':') ? 6 : 4
			}))) as never;
	};
	const run = (l: ReturnType<typeof createPinnedLookup>, opts: object = {}) =>
		new Promise<{ err: Error | null; res: unknown }>((resolve) =>
			l('x.example', opts, (err, a, f) => resolve({ err, res: f ? [a, f] : a }))
		);

	it('rejects a host that answers public first and private at connect time (rebinding)', async () => {
		const lookup = seq(['93.184.216.34'], ['127.0.0.1']);
		await expect(assertPublicUrl('http://x.example/a.png', lookup)).resolves.toBeInstanceOf(URL);
		const { err } = await run(createPinnedLookup(lookup));
		expect(err).toBeInstanceOf(UnsafeUrlError);
		expect(err?.message).toMatch(/private/);
	});

	it('rejects when any returned address is private', async () => {
		const { err } = await run(createPinnedLookup(seq(['93.184.216.34', '192.168.1.5']), isPrivateAddress), {
			all: true
		});
		expect(err).toBeInstanceOf(UnsafeUrlError);
	});

	it('returns the checked addresses in both lookup styles', async () => {
		const l = createPinnedLookup(seq(['93.184.216.34']));
		expect((await run(l, { all: true })).res).toEqual([{ address: '93.184.216.34', family: 4 }]);
		expect((await run(l)).res).toEqual(['93.184.216.34', 4]);
	});
});

describe('fetchPublicImage', () => {
	let server: http.Server;
	let port = 0;
	const handlers: Record<string, (res: http.ServerResponse) => void> = {};

	beforeAll(async () => {
		server = http.createServer((req, res) => {
			(handlers[req.url ?? '/'] ?? ((r) => r.writeHead(404).end()))(res);
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		port = (server.address() as AddressInfo).port;
	});
	afterAll(() => new Promise<void>((r) => server.close(() => r())));

	// img.test "resolves" to the local server, which this test-only check lets through; 10.0.0.5 stays blocked
	const lookup = (async (host: string) => [
		{ address: host === 'evil.test' ? '10.0.0.5' : '127.0.0.1', family: 4 }
	]) as never;
	const isPrivate = (a: string) => a !== '127.0.0.1';
	const opts = { userAgent: 'test', maxBytes: 1000, lookup, isPrivate };
	const base = () => `http://img.test:${port}`;

	it('re-checks every redirect hop', async () => {
		handlers['/redir'] = (r) => r.writeHead(302, { location: 'http://10.0.0.5/admin.png' }).end();
		await expect(fetchPublicImage(`${base()}/redir`, opts)).rejects.toThrow(/private/);
		handlers['/redir2'] = (r) => r.writeHead(302, { location: `http://evil.test:${port}/a.png` }).end();
		await expect(fetchPublicImage(`${base()}/redir2`, opts)).rejects.toThrow(/private/);
	});

	it('follows a redirect to a public host', async () => {
		handlers['/r'] = (r) => r.writeHead(302, { location: '/img' }).end();
		handlers['/img'] = (r) => r.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from([9]));
		expect([...(await fetchPublicImage(`${base()}/r`, opts))]).toEqual([9]);
	});

	it('gives up after too many redirects', async () => {
		handlers['/loop'] = (r) => r.writeHead(302, { location: '/loop' }).end();
		await expect(fetchPublicImage(`${base()}/loop`, opts)).rejects.toThrow(/too many/);
	});

	it('refuses a host that resolves to a private address at connect time', async () => {
		await expect(
			fetchPublicImage(`http://evil.test:${port}/a.png`, { userAgent: 'test', lookup, isPrivate })
		).rejects.toThrow(/private/);
		let n = 0;
		const rebinding = (async () => [
			{ address: n++ === 0 ? '93.184.216.34' : '127.0.0.1', family: 4 }
		]) as never;
		await expect(
			fetchPublicImage(`http://rebind.test:${port}/a.png`, { userAgent: 'test', lookup: rebinding })
		).rejects.toThrow(/private/);
	});

	it('enforces the declared size cap', async () => {
		handlers['/big'] = (r) =>
			r.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': '5000' }).end('x');
		await expect(fetchPublicImage(`${base()}/big`, opts)).rejects.toThrow(/larger/);
	});

	it('enforces the size cap while streaming', async () => {
		handlers['/stream'] = (r) => r.writeHead(200, { 'content-type': 'image/jpeg' }).end(Buffer.alloc(4000));
		await expect(fetchPublicImage(`${base()}/stream`, opts)).rejects.toThrow(/larger/);
	});

	it('refuses non-image responses and HTTP errors', async () => {
		handlers['/html'] = (r) => r.writeHead(200, { 'content-type': 'text/html' }).end('<html>');
		await expect(fetchPublicImage(`${base()}/html`, opts)).rejects.toThrow(/image/);
		await expect(fetchPublicImage(`${base()}/missing`, opts)).rejects.toThrow(/HTTP 404/);
	});

	it('returns the bytes of a small image', async () => {
		handlers['/ok'] = (r) => r.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from([1, 2, 3]));
		expect([...(await fetchPublicImage(`${base()}/ok`, opts))]).toEqual([1, 2, 3]);
	});
});
