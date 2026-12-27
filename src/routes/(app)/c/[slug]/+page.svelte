<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import type { SubmitFunction } from '@sveltejs/kit';
	import Cover from '$lib/components/Cover.svelte';
	import ItemCard from '$lib/components/ItemCard.svelte';
	import BackLink from '$lib/components/BackLink.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import ColorHeader from '$lib/components/ColorHeader.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import Stamp from '$lib/components/Stamp.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import CompareView from '$lib/components/CompareView.svelte';
	import type { ListView } from '$lib/list-view';
	import { categoryVars } from '$lib/kinds';

	let { data } = $props();
	const c = $derived(data.category);
	const f = $derived(data.filters);
	// On a list someone shared with the viewer: what they may do with it
	const owner = $derived(c.access === 'owner');
	const canAdd = $derived(c.access !== 'view');
	// " · shared with 2 people" after the count, for the owner of a shared list
	const sharedNote = $derived(
		owner && c.sharedWith > 0
			? ` · shared with ${c.sharedWith} ${c.sharedWith === 1 ? 'person' : 'people'}`
			: ''
	);

	/** Builds a URL from the current params with some changed (null removes; page resets). */
	function withParams(changes: Record<string, string | null>) {
		const sp = new URLSearchParams(page.url.searchParams);
		for (const [k, v] of Object.entries(changes)) {
			if (v === null || v === '') sp.delete(k);
			else sp.set(k, v);
		}
		if (!('page' in changes)) sp.delete('page');
		const s = sp.toString();
		return s ? `?${s}` : page.url.pathname;
	}

	/** The switcher: the person's own default view needs no param, any other one does */
	function viewHref(v: ListView) {
		return withParams({ view: v === data.defaultView ? null : v, page: String(data.page) });
	}

	/** The Shows view: this page's concerts under a heading per year ("2023 · 5 shows", counted over every page) */
	const showGroups = $derived(
		data.showYears
			.map((y) => ({
				year: y.year,
				heading: `${y.year} · ${y.count} ${y.count === 1 ? 'show' : 'shows'}`,
				rows: data.shows.filter((s) => s.date.startsWith(y.year))
			}))
			.filter((g) => g.rows.length)
	);

	// --- Bulk edit (Grid and List views) ---
	let selecting = $state(false);
	let picked = $state<number[]>([]);
	/** "Select all": every item matching the filters, on every page (the server re-runs the query) */
	let everything = $state(false);
	let tagMenu = $state(false);
	let busy = $state(false);
	let message = $state<string | null>(null);
	let problem = $state<string | null>(null);
	let messageTimer: ReturnType<typeof setTimeout> | undefined;

	const count = $derived(everything ? data.total : picked.length);
	const countLabel = $derived(everything ? `All ${data.total} selected` : `${picked.length} selected`);
	const isPicked = (id: number) => everything || picked.includes(id);
	/** The page's filters (no page number or view), so the server can find the same items */
	const filterQuery = $derived.by(() => {
		const sp = new URLSearchParams(page.url.searchParams);
		sp.delete('page');
		sp.delete('view');
		return sp.toString();
	});

	function clearSelection() {
		picked = [];
		everything = false;
		tagMenu = false;
	}
	function stopSelecting() {
		selecting = false;
		clearSelection();
		message = problem = null;
	}
	function toggle(id: number) {
		if (everything) {
			// Picking one by hand leaves "all": keep this page's items, minus the one let go
			picked = data.rows.map((r) => r.id).filter((n) => n !== id);
			everything = false;
		} else {
			picked = picked.includes(id) ? picked.filter((n) => n !== id) : [...picked, id];
		}
	}
	function selectAll() {
		selecting = true;
		everything = true;
		picked = data.rows.map((r) => r.id);
	}

	// A new page, filter or view (or another list) is a new selection. Read through a string so that
	// reloading the same one (after a bulk edit) keeps the result message.
	const selectionScope = $derived(`${page.url.pathname}${page.url.search} ${data.view}`);
	$effect(() => {
		void selectionScope;
		clearSelection();
		message = problem = null;
		if (untrack(() => data.view) === 'shows') selecting = false;
	});

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Escape' && menuOpen) {
			menuOpen = false;
			return;
		}
		if (e.key !== 'Escape' || !selecting) return;
		if (tagMenu) tagMenu = false;
		else stopSelecting();
	}

	const bulkRun =
		(opts: { confirm?: () => string } = {}): SubmitFunction =>
		({ cancel }) => {
			if (busy || (opts.confirm && !confirm(opts.confirm()))) {
				cancel();
				return;
			}
			busy = true;
			problem = message = null;
			return async ({ result }) => {
				try {
					if (result.type === 'success') {
						const d = (result.data ?? {}) as { bulk?: string; bulkDone?: string };
						message = d.bulk ?? 'Done';
						clearTimeout(messageTimer);
						messageTimer = setTimeout(() => (message = null), 5000);
						clearSelection();
						// After a delete the work is done; after status or tag the person may carry on
						if (d.bulkDone === 'delete') selecting = false;
						await invalidateAll();
					} else if (result.type === 'failure') {
						problem = (result.data?.bulkError as string | undefined) ?? 'That didn’t work. Try again.';
					} else if (result.type === 'redirect') {
						await goto(result.location);
					} else {
						problem = result.error?.message ?? 'That didn’t work. Try again.';
					}
				} finally {
					busy = false;
				}
			};
		};

	const totalPages = $derived(Math.max(1, Math.ceil(data.total / data.pageSize)));
	// The search box has its own place in the toolbar, so it isn't counted here
	const activeFilters = $derived(
		(data.view === 'compare'
			? [f.tag]
			: // Shows aren't filtered by field
				[f.tag, f.min, f.fav ? '1' : '', data.view === 'shows' ? '' : f.value]
		).filter(Boolean).length
	);
	/** Anything narrowing the list: the filters panel or the search box */
	const filtering = $derived(activeFilters > 0 || !!f.q);
	/** Compare only honours the search and tag; with no tags there is nothing to filter by there */
	const filtersAvailable = $derived(data.view !== 'compare' || data.tags.length > 0);
	// The panel starts open when filters are already applied
	let showFilters = $state(untrack(() => activeFilters > 0));
	/** Changes the URL in place, without a new history entry or a jump */
	const applyFilter = (changes: Record<string, string | null>) =>
		goto(withParams(changes), { replaceState: true, keepFocus: true, noScroll: true });

	// Search: the box types ahead of the URL, which follows after a short pause
	let searchText = $state(untrack(() => f.q));
	let searchInput = $state<HTMLInputElement>();
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	function onSearch() {
		clearTimeout(searchTimer);
		searchTimer = setTimeout(() => {
			const q = searchText.trim();
			if (q !== f.q) void applyFilter({ q: q || null });
		}, 300);
	}
	// "Clear filters" and back/forward change the URL: show it in the box (but never fight typing)
	$effect(() => {
		const q = f.q;
		untrack(() => {
			if (q !== searchText.trim() && document.activeElement !== searchInput) searchText = q;
		});
	});

	// The Field filter: one field at a time, its value picked from the field's own choices
	// The URL's field comes first. One picked without a value yet is kept until the list changes.
	const listId = $derived(c.id);
	let pickedField = $derived.by(() => {
		void listId;
		return '';
	});
	const activeField = $derived(
		data.filterable.find((fd) => fd.key === (f.field || pickedField)) ?? data.filterable[0]
	);
	const fieldOptions = $derived(activeField?.options ?? []);

	// The "More" menu
	let menuOpen = $state(false);
	let menuRoot = $state<HTMLElement>();

	/** Clears only the filter params; status, sort and view stay */
	const clearFiltersHref = $derived(
		withParams({ tag: null, min: null, fav: null, q: null, field: null, value: null })
	);
</script>

<svelte:head><title>{c.name} · The Whatever Tracker</title></svelte:head>
<svelte:window
	onkeydown={onKey}
	onclick={(e) => menuOpen && menuRoot && !menuRoot.contains(e.target as Node) && (menuOpen = false)}
/>

{#snippet target()}
	{#if everything}
		<input type="hidden" name="all" value="1" />
		<input type="hidden" name="query" value={filterQuery} />
	{:else}
		{#each picked as id (id)}<input type="hidden" name="ids" value={id} />{/each}
	{/if}
{/snippet}

<!-- The list's color goes to everything on the page: chips, score blocks and blank covers -->
<div style={categoryVars(c.color)}>
	<ColorHeader color={c.color}>
		<div class="md:hidden">
			<BackLink href="/categories" class="min-h-10">Lists</BackLink>
		</div>
		<div class="flex items-center gap-3">
			<div class="min-w-0 flex-1">
				<h1
					class="font-display leading-[1.05] font-extrabold tracking-tight [overflow-wrap:anywhere] {c.name
						.length > 14
						? 'text-[32px] md:text-[40px]'
						: 'text-[44px] md:text-5xl'}"
				>
					{c.name}
				</h1>
				<p class="mt-1 text-base">
					{data.total}
					{data.view === 'shows'
						? data.total === 1
							? 'show'
							: 'shows'
						: data.total === 1
							? 'item'
							: 'items'}{sharedNote}
				</p>
				{#if !owner}
					<p class="mt-0.5 flex items-center gap-1 text-sm">
						<Icon name="users" size={14} class="shrink-0" />
						<span class="min-w-0 [overflow-wrap:anywhere]"
							>{c.ownerName}'s list{c.access === 'edit' ? ' · you can edit' : ' · view only'}</span
						>
					</p>
				{/if}
			</div>
			{#if canAdd}
				<a
					href="/items/new?category={c.slug}"
					class="btn shrink-0 border-transparent bg-white px-3 text-[#15171c] hover:brightness-95 sm:px-4"
					aria-label="Add"><Icon name="plus" size={18} /><span class="hidden sm:inline">Add</span></a
				>
			{/if}
			<ListIcon icon={c.icon} size={56} class="shrink-0" />
		</div>
	</ColorHeader>

	<!-- Status chips (the Compare view has its own chips) -->
	{#if data.view !== 'compare' && c.statuses.length >= 2}
		<div class="scroll-strip mb-3 flex gap-2 md:flex-wrap">
			<a
				href={withParams({ status: null, group: null })}
				class="chip"
				class:chip-active={!f.status && !f.group}
				aria-current={!f.status && !f.group ? 'true' : undefined}>All</a
			>
			{#each c.statuses as s (s.key)}
				<a
					href={withParams({ status: f.status === s.key ? null : s.key, group: null })}
					class="chip"
					class:chip-active={f.status === s.key}
					aria-current={f.status === s.key ? 'true' : undefined}
				>
					{s.label}
					<span class="tabular-nums {f.status === s.key ? '' : 'text-muted'}"
						>{data.statusCounts[s.key] ?? 0}</span
					>
				</a>
			{/each}
		</div>
	{/if}

	<div class="mb-4 space-y-2">
		<div class="flex flex-wrap items-center gap-2">
			<div class="relative basis-full sm:basis-56 sm:flex-1">
				<Icon
					name="search"
					size={16}
					class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
				/>
				<input
					type="search"
					class="input pl-9"
					placeholder="Search this list"
					aria-label="Search this list"
					autocomplete="off"
					bind:this={searchInput}
					bind:value={searchText}
					oninput={onSearch}
				/>
			</div>
			<!-- On a phone this row is Filters, Sort, the views and More: the sort box gives up room first -->
			<div class="flex min-w-0 flex-1 items-center gap-2 sm:flex-none" class:min-w-44={selecting}>
				{#if filtersAvailable}
					<button
						type="button"
						class="btn btn-sm shrink-0 px-2.5 sm:px-3"
						onclick={() => (showFilters = !showFilters)}
						aria-expanded={showFilters}
						aria-label={activeFilters ? `Filters (${activeFilters} on)` : 'Filters'}
					>
						<!-- Just the icon on a phone, so the sort box has room -->
						<Icon name="filter" size={14} /><span class="hidden sm:inline">Filters</span>{activeFilters
							? ` ${activeFilters}`
							: ''}
					</button>
				{/if}
				{#if data.view !== 'shows' && data.view !== 'compare'}
					<form method="GET" class="contents" data-sveltekit-keepfocus data-sveltekit-replacestate>
						{#each [...page.url.searchParams].filter(([k]) => !['sort', 'page'].includes(k)) as [k, v] (k)}
							<input type="hidden" name={k} value={v} />
						{/each}
						<select
							name="sort"
							class="input min-h-9 w-auto min-w-0 rounded-[14px] py-0 text-xs md:min-h-8"
							class:min-w-32={selecting}
							aria-label="Sort by"
							onchange={(e) => (e.currentTarget as HTMLSelectElement).form?.requestSubmit()}
						>
							<option value="logged" selected={f.sort === 'logged'}>Last logged</option>
							<option value="rating" selected={f.sort === 'rating'}>Highest rated</option>
							<option value="title" selected={f.sort === 'title'}>Title A–Z</option>
							<option value="added" selected={f.sort === 'added'}>Date added</option>
							{#if data.hasPlays || f.sort === 'plays'}
								<option value="plays" selected={f.sort === 'plays'}>Most played</option>
							{/if}
						</select>
					</form>
				{/if}
			</div>
			<div class="ml-auto flex shrink-0 items-center gap-2">
				{#if selecting}
					<button class="btn btn-primary btn-sm" aria-pressed="true" onclick={stopSelecting}>
						<Icon name="check" size={14} /> Done
					</button>
				{/if}
				<div class="flex rounded-2xl bg-surface p-0.5">
					<a
						href={viewHref('grid')}
						class={['btn btn-ghost btn-sm px-2 md:px-3', data.view === 'grid' && 'cat-fill']}
						aria-current={data.view === 'grid' ? 'true' : undefined}
						aria-label="Grid view"><Icon name="grid" size={16} /></a
					>
					<a
						href={viewHref('list')}
						class={['btn btn-ghost btn-sm px-2 md:px-3', data.view === 'list' && 'cat-fill']}
						aria-current={data.view === 'list' ? 'true' : undefined}
						aria-label="List view"><Icon name="list" size={16} /></a
					>
					{#if data.concerts}
						<a
							href={viewHref('shows')}
							class={['btn btn-ghost btn-sm px-2 md:px-3', data.view === 'shows' && 'cat-fill']}
							aria-current={data.view === 'shows' ? 'true' : undefined}
							aria-label="Shows view"
							title="Shows"><Icon name="ticket" size={16} /></a
						>
					{/if}
					{#if data.shared}
						<a
							href={viewHref('compare')}
							class={['btn btn-ghost btn-sm px-2 md:px-3', data.view === 'compare' && 'cat-fill']}
							aria-current={data.view === 'compare' ? 'true' : undefined}
							aria-label="Compare view"
							title="Compare ratings"><Icon name="users" size={16} /></a
						>
					{/if}
				</div>
				<div class="relative" bind:this={menuRoot}>
					<button
						type="button"
						class="btn btn-sm px-2"
						aria-label="More"
						aria-haspopup="menu"
						aria-expanded={menuOpen}
						onclick={() => (menuOpen = !menuOpen)}
					>
						<span class="text-base leading-none" aria-hidden="true">⋯</span>
					</button>
					{#if menuOpen}
						<div
							class="absolute top-full right-0 z-30 mt-2 w-56 max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-border bg-bg p-1 shadow-xl"
							role="menu"
						>
							{#if data.view !== 'shows' && data.rows.length && !selecting}
								<button
									type="button"
									role="menuitem"
									class="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-surface-2"
									onclick={() => {
										menuOpen = false;
										selecting = true;
									}}
								>
									<Icon name="check" size={16} /> Bulk edit
								</button>
							{/if}
							{#if owner}
								<a
									role="menuitem"
									href="/c/{c.slug}/import"
									class="flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm hover:bg-surface-2"
								>
									<Icon name="upload" size={16} /> Import
								</a>
								<a
									role="menuitem"
									href="/c/{c.slug}/duplicates"
									class="flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm hover:bg-surface-2"
								>
									<Icon name="search" size={16} /> Find duplicates
								</a>
							{/if}
							<a
								role="menuitem"
								href="/categories/{c.slug}/edit"
								class="flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm hover:bg-surface-2"
							>
								<Icon name="settings" size={16} /> List settings
							</a>
						</div>
					{/if}
				</div>
			</div>
		</div>
	</div>

	{#if showFilters && filtersAvailable}
		<div class="card mb-5 grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
			{#if data.tags.length}
				<div>
					<label class="label" for="flt-tag">Tag</label>
					<select
						class="input"
						id="flt-tag"
						onchange={(e) => applyFilter({ tag: e.currentTarget.value || null })}
					>
						<option value="">Any</option>
						{#each data.tags as t (t)}<option value={t} selected={f.tag === t}>{t}</option>{/each}
					</select>
				</div>
			{/if}
			{#if data.view !== 'compare'}
				<div>
					<label class="label" for="flt-min">Rating at least (out of 10)</label>
					<input
						class="input"
						id="flt-min"
						type="number"
						step="0.5"
						min="0.5"
						max="10"
						value={f.min}
						onchange={(e) => applyFilter({ min: e.currentTarget.value || null })}
					/>
				</div>
				{#if data.filterable.length && data.view !== 'shows'}
					<div>
						<label class="label" for="flt-field">Field</label>
						<div class="flex gap-2">
							<select
								class="input"
								id="flt-field"
								value={activeField?.key}
								onchange={(e) => {
									pickedField = e.currentTarget.value;
									if (f.field || f.value) applyFilter({ field: null, value: null });
								}}
							>
								{#each data.filterable as fd (fd.key)}
									<option value={fd.key}>{fd.label}</option>
								{/each}
							</select>
							<select
								class="input"
								aria-label="Field value"
								onchange={(e) => {
									// Back to "Any" leaves this field showing
									pickedField = activeField.key;
									applyFilter({
										field: e.currentTarget.value ? activeField.key : null,
										value: e.currentTarget.value || null
									});
								}}
							>
								<option value="">Any</option>
								{#each fieldOptions as o (o)}
									<option value={o} selected={f.field === activeField?.key && f.value === o}>{o}</option>
								{/each}
							</select>
						</div>
					</div>
				{/if}
				<label class="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						checked={f.fav}
						class="h-4 w-4 accent-[var(--accent)]"
						onchange={(e) => applyFilter({ fav: e.currentTarget.checked ? '1' : null })}
					/>
					Favorites only
				</label>
			{/if}
			<div class="flex gap-2 sm:col-span-2 lg:col-span-4">
				<a class="btn btn-sm" href={clearFiltersHref} data-sveltekit-replacestate>Clear filters</a>
			</div>
		</div>
	{/if}

	{#if data.view === 'shows' && data.shows.length === 0}
		<div class="card p-8 text-center">
			<Icon name="ticket" size={32} class="mx-auto mb-2 text-muted" />
			<p class="mb-4 text-sm text-muted">
				{filtering || f.status
					? 'No shows match these filters.'
					: 'No shows yet. Log a concert on an artist and it shows up here.'}
			</p>
			{#if filtering}
				<a class="btn btn-sm" href={clearFiltersHref}>Clear filters</a>
			{/if}
		</div>
	{:else if data.view === 'shows'}
		<div class="space-y-6">
			{#each showGroups as g (g.year)}
				<section>
					<h2 class="mb-1 font-display text-xl font-bold">{g.heading}</h2>
					<div class="divide-y divide-border">
						{#each g.rows as s (s.logId)}
							<a
								href="/items/{s.itemId}#log-{s.logId}"
								class="flex items-center gap-3.5 py-2.5 hover:bg-surface"
							>
								<div
									class="flex h-[54px] w-[54px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] not-has-[img]:cat-fill has-[img]:bg-surface-2"
								>
									<Cover src={s.coverUrl} loading="lazy" class="h-full w-full object-cover">
										<ListIcon icon={c.icon} size={24} />
									</Cover>
								</div>
								<div class="min-w-0 flex-1">
									<p class="truncate font-bold">{s.artist}</p>
									{#if s.tour}<p class="truncate text-sm">{s.tour}</p>{/if}
									{#if s.place || s.songs !== null}
										<p class="truncate text-sm text-muted">
											{[s.place, s.songs !== null ? `${s.songs} ${s.songs === 1 ? 'song' : 'songs'}` : '']
												.filter(Boolean)
												.join(' · ')}
										</p>
									{/if}
									<!-- The year is in the heading above -->
									<Stamp date={s.date} year={false} />
								</div>
								<span class="shrink-0"><ScoreBlock value={s.rating} /></span>
							</a>
						{/each}
					</div>
				</section>
			{/each}
		</div>
	{:else if data.view === 'compare' && data.compare}
		<CompareView
			people={data.compare.people}
			items={data.compare.items}
			filter={data.compare.filter}
			sort={data.compare.sort}
			counts={data.compare.counts}
			summary={data.compare.summary}
			statuses={c.statuses}
			hrefFor={withParams}
			filtered={!!(f.q || f.tag)}
		/>
	{:else if data.rows.length === 0}
		<div class="card p-8 text-center">
			<div class="mb-2 flex justify-center text-muted"><ListIcon icon={c.icon} size={32} /></div>
			<p class="mb-4 text-sm text-muted">
				{data.total === 0 && !filtering && !f.status
					? 'No items in this list yet.'
					: 'Nothing matches these filters.'}
			</p>
			<div class="flex flex-wrap justify-center gap-2">
				{#if canAdd}
					<a class="btn btn-primary" href="/items/new?category={c.slug}"
						><Icon name="plus" size={18} /> Add item</a
					>
				{/if}
				{#if filtering}
					<a class="btn btn-sm" href={clearFiltersHref}>Clear filters</a>
				{/if}
				{#if owner && data.total === 0 && !filtering && !f.status}
					<a class="btn" href="/c/{c.slug}/import"
						><Icon name="upload" size={16} /> Have a spreadsheet? Import it</a
					>
				{/if}
			</div>
		</div>
	{:else if data.view === 'grid'}
		<div class="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
			{#each data.rows as item (item.id)}
				<ItemCard
					{item}
					statuses={c.statuses}
					cardFields={data.cardFields}
					icon={c.icon}
					{selecting}
					selected={isPicked(item.id)}
					ontoggle={() => toggle(item.id)}
				/>
			{/each}
		</div>
	{:else}
		<div class="divide-y divide-border">
			{#each data.rows as item (item.id)}
				<ItemCard
					{item}
					statuses={c.statuses}
					cardFields={data.cardFields}
					icon={c.icon}
					view="list"
					{selecting}
					selected={isPicked(item.id)}
					ontoggle={() => toggle(item.id)}
				/>
			{/each}
		</div>
	{/if}

	{#if totalPages > 1}
		<nav class="mt-8 flex items-center justify-center gap-3" aria-label="Pages">
			{#if data.page > 1}
				<a class="btn btn-sm" href={withParams({ page: String(data.page - 1) })}>Previous</a>
			{/if}
			<span class="text-sm text-muted">Page {data.page} of {totalPages}</span>
			{#if data.page < totalPages}
				<a class="btn btn-sm" href={withParams({ page: String(data.page + 1) })}>Next</a>
			{/if}
		</nav>
	{/if}

	{#if selecting || message || problem}
		{#if selecting}<div class="h-20" aria-hidden="true"></div>{/if}
		{#if count > 0 || message || problem}
			<!-- Phones: above the bottom tab bar (and the now-watching bar); desktop: floating over the content -->
			<div
				class="pointer-events-none fixed inset-x-0 bottom-[calc(4.5rem+1px+env(safe-area-inset-bottom)+var(--watch-bar,0px))] z-30 px-2 md:bottom-4 md:left-64 md:px-8"
			>
				<div
					class="pointer-events-auto relative mx-auto flex max-w-3xl flex-wrap items-center gap-2 rounded-[18px] border border-border bg-bg p-2 shadow-xl"
				>
					{#if count > 0}
						<span class="px-2 text-sm font-medium tabular-nums">{countLabel}</span>
						{#if !everything && data.total > picked.length}
							<button class="btn btn-ghost btn-sm" onclick={selectAll}>Select all {data.total}</button>
						{/if}
						<button class="btn btn-ghost btn-sm" onclick={clearSelection}>Clear</button>
						<div class="ml-auto flex flex-wrap items-center gap-2">
							<form method="POST" action="?/bulkStatus" use:enhance={bulkRun()} class="contents">
								{@render target()}
								<select
									name="status"
									class="input min-h-9 w-auto rounded-[14px] py-0 text-xs md:min-h-8"
									aria-label="Set status for the selected items"
									disabled={busy}
									onchange={(e) => {
										const el = e.currentTarget;
										if (el.value) el.form?.requestSubmit();
										el.value = '';
									}}
								>
									<option value="">Status…</option>
									{#each c.statuses as st (st.key)}<option value={st.key}>{st.label}</option>{/each}
								</select>
							</form>
							{#if data.canEdit}
								<button
									class="btn btn-sm"
									aria-expanded={tagMenu}
									aria-haspopup="true"
									onclick={() => (tagMenu = !tagMenu)}>Tag</button
								>
								<form
									method="POST"
									action="?/bulkDelete"
									class="contents"
									use:enhance={bulkRun({
										confirm: () =>
											`Delete ${count + (count === 1 ? ' item' : ' items')}? Their logs and photos go too. This can't be undone.`
									})}
								>
									{@render target()}
									<button class="btn btn-danger btn-sm" disabled={busy}
										><Icon name="trash" size={14} />Delete</button
									>
								</form>
							{/if}
						</div>
						{#if tagMenu && data.canEdit}
							<div
								class="absolute right-0 bottom-full mb-2 w-72 max-w-full space-y-3 rounded-[18px] border border-border bg-bg p-3 shadow-xl"
							>
								<form method="POST" action="?/bulkTag" use:enhance={bulkRun()} class="flex gap-2">
									{@render target()}
									<input
										class="input min-h-8 py-0 text-sm"
										name="add"
										list="bulk-tags"
										placeholder="Add a tag"
										aria-label="Tag to add"
										maxlength="40"
										autocomplete="off"
									/>
									<datalist id="bulk-tags">
										{#each data.tags as t (t)}<option value={t}></option>{/each}
									</datalist>
									<button class="btn btn-primary btn-sm" disabled={busy}>Add</button>
								</form>
								{#if data.tags.length}
									<form method="POST" action="?/bulkTag" use:enhance={bulkRun()}>
										{@render target()}
										<p class="mb-1 text-xs text-muted">Remove a tag from them</p>
										<div class="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
											{#each data.tags as t (t)}
												<button class="chip" name="remove" value={t} disabled={busy}>{t} ×</button>
											{/each}
										</div>
									</form>
								{/if}
							</div>
						{/if}
					{/if}
					{#if message}
						<p class="ok-box" role="status">{message}</p>
					{/if}
					{#if problem}
						<p class="error-box" role="alert">{problem}</p>
					{/if}
				</div>
			</div>
		{/if}
	{/if}
</div>
