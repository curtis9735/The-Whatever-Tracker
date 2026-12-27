import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { env } from '$env/dynamic/private';
import {
	categoryItemCount,
	cleanProviderKinds,
	deleteCategoryWithItems,
	getCategoryBySlug,
	parseOptions,
	saveListSettings,
	uniqueStatusKeys,
	type FieldChange
} from '$lib/server/services/categories';
import { formBool, formString, formText, parseJsonField } from '$lib/server/forms';
import { cleanDefaultView, isConcertList } from '$lib/server/services/concerts';
import { householdMembers, leaveList, listSharesOf, setMyListSettings } from '$lib/server/services/access';
import {
	createShareLink,
	getShareLink,
	parseExpiry,
	setShareExpiry,
	turnOffShareLink
} from '$lib/server/services/share-links';
import { enabledKinds } from '$lib/server/providers/registry';
import { setlistfmEnabled } from '$lib/server/providers/setlistfm';
import { canLookUp, CATEGORY_COLORS, KINDS, LOG_SOURCES } from '$lib/kinds';
import { cleanIcon } from '$lib/icons';
import { FIELD_TYPES } from '$lib/fields';
import type { FieldType, ShareRole } from '$lib/types';
import type { Actions, PageServerLoad } from './$types';

const StatusList = z
	.array(
		z.object({
			key: z.string().max(60).optional(),
			label: z.string().trim().min(1, 'Every status needs a name.').max(60),
			group: z.enum(['planned', 'active', 'done', 'dropped']),
			started: z.boolean().optional()
		})
	)
	.min(1, 'Keep at least one status.')
	.max(20);

const FieldList = z
	.array(
		z.object({
			id: z.number().int().positive().nullable(),
			scope: z.enum(['item', 'log']),
			type: z.enum(FIELD_TYPES.map((t) => t.value) as [FieldType, ...FieldType[]]),
			label: z.string().max(60),
			unit: z.string().max(20),
			options: z.string().max(20000),
			showOnCard: z.boolean(),
			removed: z.boolean()
		})
	)
	.max(200);

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const userId = locals.user!.id;
	// Anyone with the list sees this page: its owner the settings, the others their own choices for it
	const cat = getCategoryBySlug(userId, params.slug);
	const owner = cat.category.access === 'owner';
	const enabled = enabledKinds();
	const roles = new Map<number, ShareRole>();
	const link = owner ? shareLinkView(userId, cat.category.id, url) : null;
	if (owner) for (const s of listSharesOf(cat.category.id)) roles.set(s.id, s.role);
	return {
		...cat,
		/** Everyone else here, and what they can do with the list (the owner's page only) */
		people: owner
			? householdMembers(userId).map((p) => ({ ...p, role: roles.get(p.id) ?? ('none' as const) }))
			: [],
		/** The list's link for people without an account (the owner's page only) */
		shareLink: link,
		itemCount: categoryItemCount(cat.category.id),
		kinds: KINDS.map((k) => ({ ...k, enabled: canLookUp(k.key, enabled) })),
		logSources: LOG_SOURCES.map((s) => ({ ...s, enabled: setlistfmEnabled() })),
		colors: Object.entries(CATEGORY_COLORS),
		/** Concert lists also have a Shows view to open in */
		concerts: isConcertList(userId, cat.category.id),
		isNew: url.searchParams.get('new') === '1'
	};
};

/** The link as the settings page shows it, with the address friends open: ORIGIN when it's set */
function shareLinkView(userId: number, categoryId: number, url: URL) {
	const link = getShareLink(userId, categoryId);
	if (!link) return null;
	const { token, ...rest } = link;
	return { ...rest, url: `${(env.ORIGIN || url.origin).replace(/\/+$/, '')}/s/${token}` };
}

function ownedCategory(userId: number, slug: string) {
	return getCategoryBySlug(userId, slug, 'owner').category;
}

const SHARE_CHOICES = new Map<string, ShareRole | null>([
	['none', null],
	['view', 'view'],
	['edit', 'edit']
]);

export const actions: Actions = {
	save: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const category = ownedCategory(userId, params.slug);
		const form = await request.formData();
		const name = formText(form, 'name', 60);
		if (!name) return fail(400, { message: 'Give the list a name.' });
		const color = formString(form, 'color', 'slate');

		const parsedStatuses = parseJsonField(form, 'statuses_json', StatusList, {
			unreadable: 'Statuses could not be read.',
			invalid: (e) => e.issues[0]?.message ?? 'Check the statuses.'
		});
		if (!parsedStatuses.ok) return fail(400, { message: parsedStatuses.message });
		const statuses = uniqueStatusKeys(parsedStatuses.data);

		const providerKinds = cleanProviderKinds(
			form.getAll('providerKinds').map(String),
			category.providerKinds
		);

		// Fields: renamed, reordered, added or removed on the page, all saved here
		const fieldList = parseJsonField(form, 'fields_json', FieldList, {
			unreadable: 'The fields could not be read. Reload the page and try again.'
		});
		if (!fieldList.ok) return fail(400, { message: fieldList.message });
		const fields: FieldChange[] = [];
		for (const f of fieldList.data) {
			const label = f.label.trim();
			const options = parseOptions(f.options);
			if (!f.removed && !label) return fail(400, { message: 'Every field needs a name.' });
			const picks = f.type === 'select' || f.type === 'multiselect';
			if (!f.removed && f.id === null && picks && !options.length) {
				return fail(400, { message: `List the choices for “${label}”, separated by commas.` });
			}
			fields.push({ ...f, label, unit: f.unit.trim() || null, options });
		}

		// Sharing: one share_<userId> choice per person on the page (someone added since is left as is)
		const shares: { userId: number; role: ShareRole | null }[] = [];
		for (const p of householdMembers(userId)) {
			const choice = form.get(`share_${p.id}`);
			if (choice === null) continue;
			if (!SHARE_CHOICES.has(String(choice))) {
				return fail(400, { message: 'Sharing could not be read. Reload the page and try again.' });
			}
			shares.push({ userId: p.id, role: SHARE_CHOICES.get(String(choice))! });
		}

		// Only on the page for shared lists; otherwise left as it is
		const compareEnabled = form.has('compare_setting') ? formBool(form, 'compareEnabled') : undefined;

		const slug = saveListSettings(
			userId,
			category.id,
			{
				name,
				icon: cleanIcon(form.get('icon')),
				color: color in CATEGORY_COLORS ? color : 'slate',
				statuses,
				providerKinds,
				showUpNext: formBool(form, 'showUpNext'),
				// Compare can be turned on and chosen as the default in one save
				defaultView: cleanDefaultView(userId, category.id, form.get('defaultView'), compareEnabled),
				// Only on the page for lists of shows, movies or games; otherwise left as it is
				showInCalendar: form.has('calendar_setting') ? formBool(form, 'showInCalendar') : undefined,
				compareEnabled,
				sealedScores: form.has('sealed_setting') ? formBool(form, 'sealedScores') : undefined
			},
			fields,
			shares
		);
		redirect(303, `/categories/${slug}/edit?saved=1`);
	},

	delete: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const category = ownedCategory(userId, params.slug);
		const confirmName = formText(await request.formData(), 'confirm');
		if (confirmName !== category.name) {
			return fail(400, { deleteMessage: `Type “${category.name}” to confirm.` });
		}
		await deleteCategoryWithItems(userId, category.id);
		redirect(303, '/categories');
	},

	/** The link for people without an account: turned on, or replaced by a new one (the old one stops working) */
	shareOn: async ({ locals, params, url }) => {
		const userId = locals.user!.id;
		const category = ownedCategory(userId, params.slug);
		createShareLink(userId, category.id);
		return { share: shareLinkView(userId, category.id, url) };
	},

	shareOff: async ({ locals, params }) => {
		const userId = locals.user!.id;
		turnOffShareLink(userId, ownedCategory(userId, params.slug).id);
		return { share: null };
	},

	shareExpiry: async ({ request, locals, params, url }) => {
		const userId = locals.user!.id;
		const category = ownedCategory(userId, params.slug);
		const form = await request.formData();
		const expiresAt = parseExpiry(formString(form, 'expiry'), formString(form, 'expiry_date'));
		if (expiresAt === 'invalid') return fail(400, { shareMessage: 'Pick a day that is still to come.' });
		setShareExpiry(userId, category.id, expiresAt);
		return { share: shareLinkView(userId, category.id, url) };
	},

	/** Someone the list is shared with: their own Up next, Calendar and default view choices for it */
	mine: async ({ request, locals, params }) => {
		const userId = locals.user!.id;
		const { category } = getCategoryBySlug(userId, params.slug);
		const form = await request.formData();
		setMyListSettings(userId, category.id, {
			showUpNext: form.get('showUpNext') === 'on',
			defaultView: cleanDefaultView(userId, category.id, form.get('defaultView')),
			// Only on the page for lists of shows, movies or games; otherwise left as it is
			showInCalendar: form.has('calendar_setting') ? form.get('showInCalendar') === 'on' : undefined
		});
		return { mineSaved: true };
	},

	/** Someone the list is shared with stops seeing it */
	leave: async ({ locals, params }) => {
		const userId = locals.user!.id;
		const { category } = getCategoryBySlug(userId, params.slug);
		if (category.access === 'owner') {
			return fail(400, { leaveMessage: "It's your list: delete it instead." });
		}
		leaveList(userId, category.id);
		redirect(303, '/categories');
	}
};
