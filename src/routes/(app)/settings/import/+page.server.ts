import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fail, redirect } from '@sveltejs/kit';
import { cfg } from '$lib/server/config';
import {
	applyYamtrackImport,
	ImportError,
	planYamtrackImport,
	previewYamtrackImport
} from '$lib/server/import/yamtrack';
import { getSource, SOURCES } from '$lib/server/import/sources';
import { startUpload } from '$lib/server/import/jobs';
import { LIMITS, tooLargeMessage } from '$lib/server/import/zip';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => {
	const source = url.searchParams.get('source') ?? '';
	return {
		sources: Object.values(SOURCES).map((s) => ({
			id: s.id,
			label: s.label,
			instructions: s.instructions,
			brings: s.brings,
			accept: s.accept
		})),
		source,
		token: url.searchParams.get('token') ?? ''
	};
};

function tmpFile(userId: number, token: string) {
	if (!/^[0-9a-f-]{36}$/.test(token)) return null;
	return path.join(cfg().tmpDir, `yamtrack-u${userId}-${token}.csv`);
}

export const actions: Actions = {
	/** Letterboxd, Trakt and the other sources that look titles up: read the files, then follow the job */
	start: async ({ request, locals }) => {
		const form = await request.formData();
		const sourceId = String(form.get('source') ?? '');
		if (!getSource(sourceId)) return fail(400, { message: 'Choose where the file comes from.' });
		const files = form.getAll('file').filter((f): f is File => f instanceof File && f.size > 0);
		if (!files.length) return fail(400, { message: 'Choose the file you exported.', source: sourceId });
		let token: string;
		try {
			const uploads = await Promise.all(
				files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))
			);
			token = await startUpload(locals.user!.id, sourceId, uploads);
		} catch (e) {
			if (e instanceof ImportError) return fail(400, { message: e.message, source: sourceId });
			throw e;
		}
		redirect(303, `/settings/import?source=${sourceId}&token=${token}`);
	},

	preview: async ({ request, locals }) => {
		const userId = locals.user!.id;
		const file = (await request.formData()).get('file');
		if (!(file instanceof File) || file.size === 0)
			return fail(400, { message: 'Choose your Yamtrack CSV export.' });
		if (file.size > LIMITS.upload) return fail(400, { message: tooLargeMessage('That file') });
		const text = await file.text();
		try {
			const plan = planYamtrackImport(text);
			const token = crypto.randomUUID();
			await fs.mkdir(cfg().tmpDir, { recursive: true });
			await fs.writeFile(tmpFile(userId, token)!, text, 'utf8');
			return {
				token,
				fileName: file.name,
				rows: plan.rows,
				skipped: plan.skipped,
				summary: previewYamtrackImport(userId, plan)
			};
		} catch (e) {
			if (e instanceof ImportError) return fail(400, { message: e.message });
			throw e;
		}
	},

	commit: async ({ request, locals }) => {
		const userId = locals.user!.id;
		const token = String((await request.formData()).get('token') ?? '');
		const file = tmpFile(userId, token);
		if (!file) return fail(400, { message: 'The upload expired. Choose the file again.' });
		let text: string;
		try {
			text = await fs.readFile(file, 'utf8');
		} catch {
			return fail(400, { message: 'The upload expired. Choose the file again.' });
		}
		const result = applyYamtrackImport(userId, planYamtrackImport(text));
		await fs.rm(file, { force: true });
		return { done: result };
	}
};
