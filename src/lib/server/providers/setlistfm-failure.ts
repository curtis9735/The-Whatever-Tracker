import { error } from '@sveltejs/kit';
import { ProviderError } from './util';

/** Turns a failed setlist.fm request into the HTTP error the routes answer with */
export function setlistFailure(e: unknown): never {
	if (e instanceof ProviderError) error(e.status >= 500 ? e.status : 502, e.message);
	if ((e as Error).name === 'TimeoutError') error(502, 'setlist.fm took too long to answer');
	throw e;
}
