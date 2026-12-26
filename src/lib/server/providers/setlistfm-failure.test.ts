import { describe, expect, it } from 'vitest';
import { setlistFailure } from './setlistfm-failure';
import { ProviderError } from './util';

const thrown = (e: unknown) => {
	try {
		setlistFailure(e);
	} catch (out) {
		return out;
	}
};

describe('setlistFailure', () => {
	it('says when setlist.fm was too slow', () => {
		expect(thrown(new DOMException('timed out', 'TimeoutError'))).toMatchObject({
			status: 502,
			body: { message: 'setlist.fm took too long to answer' }
		});
	});

	it('passes on provider messages and leaves other errors alone', () => {
		expect(thrown(new ProviderError('busy', 503, 'rate'))).toMatchObject({ status: 503 });
		expect(thrown(new ProviderError('not found', 404, 'notfound'))).toMatchObject({ status: 502 });
		const other = new Error('boom');
		expect(thrown(other)).toBe(other);
	});
});
