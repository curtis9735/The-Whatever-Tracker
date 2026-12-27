<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import ImagePicker from '$lib/components/ImagePicker.svelte';
	import ItemForm from '$lib/components/ItemForm.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import LogFields from '$lib/components/LogFields.svelte';
	import MetadataMatch from '$lib/components/MetadataMatch.svelte';
	import ShowProgress from '$lib/components/ShowProgress.svelte';
	import { ownersProgressFields, PROGRESS_KEYS } from '$lib/episodes';
	import { categoryVars, KIND_BY_KEY, lookupKinds, PROVIDER_LABELS, SETLIST_SOURCE } from '$lib/kinds';
	import { isFinished } from '$lib/status';
	import type { SearchResult } from '$lib/types';
	import { unsavedChanges } from '$lib/unsaved.svelte';

	let { data, form } = $props();
	const cat = $derived(data.chosen.category);
	let busy = $state(false);
	let formEl = $state<HTMLFormElement>();
	const unsaved = unsavedChanges(() => formEl);

	// Picking a finished status (Completed, Tasted, Seen…) asks "When" instead of a separate log step
	let status = $state<string | undefined>(undefined);
	const finished = $derived(isFinished(cat.statuses, status));
	const setlistShow = $derived(data.setlistReady && cat.providerKinds.includes(SETLIST_SOURCE));

	// Look the name up on this list's metadata sources (e.g. TMDB for Movies) as it's typed
	// A new name in the URL (search's "Create" or a scan while already here) replaces the name and match;
	// reloading the same URL leaves typed text alone
	const defaultTitle = $derived(data.defaults.title);
	let title = $derived(defaultTitle);
	let match = $derived.by((): SearchResult | null => {
		void defaultTitle;
		return null;
	});
	const matchKinds = $derived(data.searchKinds.filter((k) => lookupKinds(cat.providerKinds).includes(k)));
	const missingSources = $derived(
		[
			...new Set(
				cat.providerKinds
					.filter((k) => KIND_BY_KEY.has(k) && !data.searchKinds.includes(k))
					.map((k) => PROVIDER_LABELS[k.split(':')[0]])
			)
		].join(' and ')
	);

	// A show from TMDB: progress is picked from its real episodes instead of typed in
	const tvMatch = $derived(match?.provider === 'tmdb' && match.kind === 'tv' ? match : null);
	// …and on someone else's list a show's current season/episode fields are theirs, not the viewer's
	const formFields = $derived(
		tvMatch ||
			(data.chosen.category.access !== 'owner' &&
				ownersProgressFields(null, data.chosen.category.providerKinds))
			? data.chosen.itemFields.filter((f) => !PROGRESS_KEYS.includes(f.key))
			: data.chosen.itemFields
	);

	function onMatch(r: SearchResult | null) {
		if (r) title = r.title;
		unsaved.check(); // the lookup filled the name from code, not from typing
	}

	// What was typed and doesn't fit in the URL (a description can be long), kept across a list switch.
	// It rides on that history entry, so a new name from search or a scan arrives without it
	type Carried = { description: string; tags: string; favorite: boolean; notes: string };
	const carried = $derived((page.state as { carried?: Carried }).carried);

	function switchCategory(slug: string) {
		match = null;
		status = undefined; // the other list has its own statuses; ItemForm picks its first

		const sp = new URLSearchParams(page.url.searchParams);
		sp.set('category', slug);
		// Keep what was typed so far when the form re-renders for the other list
		for (const name of ['title', 'subtitle', 'barcode'] as const) {
			const el = document.getElementById(name) as HTMLInputElement | null;
			if (el?.value) sp.set(name, el.value);
		}
		const typed = new FormData(formEl);
		const state = {
			carried: {
				description: String(typed.get('description') ?? ''),
				tags: String(typed.get('tags') ?? ''),
				favorite: typed.has('favorite'),
				// The notes field only shows for a finished status: without it, keep the earlier ones
				notes: String(typed.get('log_notes') ?? carried?.notes ?? '')
			}
		};
		// What was typed travels with it, so this is not leaving
		unsaved.skipNext(true);
		goto(`?${sp}`, { replaceState: true, keepFocus: true, noScroll: true, state });
	}
</script>

<svelte:head><title>New {cat.name} · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-2xl" style={categoryVars(cat.color)}>
	<div class="cat-fill mb-5 flex items-center justify-between gap-4 rounded-[18px] px-5 py-4">
		<h1 class="min-w-0 font-display text-3xl font-extrabold tracking-tight break-words">Add to {cat.name}</h1>
		<ListIcon icon={cat.icon} size={40} class="shrink-0" />
	</div>

	<div class="mb-5">
		<label class="label" for="category-switch">List</label>
		<select
			class="input"
			id="category-switch"
			value={cat.slug}
			onchange={(e) => switchCategory((e.currentTarget as HTMLSelectElement).value)}
		>
			{#each data.lists as c (c.id)}<option value={c.slug}
					>{c.icon} {c.name}{c.ownerName ? ` (${c.ownerName}'s)` : ''}</option
				>{/each}
		</select>
		{#if cat.ownerName}
			<p class="hint">
				{cat.ownerName}'s list: everyone it's shared with sees what you add. Your status and favorite are just
				yours, and so are your logs and their ratings.
			</p>
		{/if}
		{#if missingSources && !matchKinds.length}
			<p class="hint">
				Connect {missingSources} under
				<a class="font-medium underline" href="/settings#integrations">Me → Online lookups</a> to fill in posters
				and details automatically.
			</p>
		{/if}
	</div>

	<form
		method="POST"
		enctype="multipart/form-data"
		class="space-y-6"
		bind:this={formEl}
		use:enhance={() => {
			busy = true;
			unsaved.markSaving();
			return async ({ update }) => {
				await update({ reset: false });
				busy = false;
				unsaved.doneSaving();
			};
		}}
	>
		<input type="hidden" name="categoryId" value={cat.id} />
		{#if form?.message}
			<p class="error-box" role="alert">
				{form.message}
				{#if 'existingId' in form && form.existingId}
					<a class="font-medium underline" href="/items/{form.existingId}">Open it</a>
				{/if}
			</p>
		{/if}

		{#key cat.id}
			<ItemForm
				category={cat}
				itemFields={formFields}
				allTags={data.allTags}
				bind:title
				bind:status
				showRating
				values={{
					title: data.defaults.title,
					subtitle: data.defaults.subtitle,
					barcode: data.defaults.barcode,
					status: cat.statuses[0]?.key,
					description: carried?.description,
					tags: carried?.tags
						.split(',')
						.map((t) => t.trim())
						.filter(Boolean),
					favorite: carried?.favorite
				}}
			>
				{#snippet afterTitle()}
					{#if matchKinds.length}
						<MetadataMatch kinds={matchKinds} query={title} bind:selected={match} onselect={onMatch} />
					{/if}
				{/snippet}
				{#snippet afterStatus()}
					{#if tvMatch}
						<ShowProgress tmdbId={tvMatch.id} statuses={cat.statuses} bind:status />
					{/if}
					{#if finished}
						<!-- A finished status means it already happened: record when as the first log -->
						<div class="space-y-3 rounded-[18px] bg-surface p-4">
							<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:items-end">
								<div>
									<label class="label" for="log_date">When</label>
									<input class="input" id="log_date" name="log_date" type="date" value={data.today} />
								</div>
								<p class="hint sm:mb-3">
									Saved as its first log, with your rating below. Clear the date to skip.
								</p>
							</div>
							{#if setlistShow}
								<p class="hint mt-0">The show's venue and setlist are pulled from setlist.fm for that day.</p>
							{/if}
							<details>
								<summary class="min-h-10 cursor-pointer content-center text-sm font-medium">
									More about this time (where, notes, photos)
								</summary>
								<div class="mt-3 space-y-4">
									<LogFields
										logFields={data.chosen.logFields}
										values={{ notes: carried?.notes }}
										dateDefault={data.today}
										showDate={false}
										showRating={false}
										locationLabel={setlistShow ? 'Venue' : 'Where'}
									/>
									<ImagePicker prefix="logimg_" label="Photos from this time" />
								</div>
							</details>
						</div>
					{/if}
				{/snippet}
			</ItemForm>
		{/key}

		<div class="card p-4">
			<ImagePicker prefix="img_" label="Photos" defaultUrl={data.defaults.image} />
		</div>

		<div class="sticky-actions">
			<div class="card flex flex-wrap items-center gap-3 bg-bg p-3 shadow-lg">
				<button class="btn btn-primary flex-1 sm:flex-none" disabled={busy}>
					{busy ? 'Saving…' : 'Save'}
				</button>
				<a class="btn" href="/c/{cat.slug}">Cancel</a>
				{#if unsaved.dirty}<p class="text-sm text-muted">You have unsaved changes.</p>{/if}
			</div>
		</div>
	</form>
</div>
