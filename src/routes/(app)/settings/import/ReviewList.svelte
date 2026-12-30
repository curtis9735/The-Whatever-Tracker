<script lang="ts">
	import type { SvelteSet } from 'svelte/reactivity';
	import Cover from '$lib/components/Cover.svelte';
	import { formatDate } from '$lib/dates';
	import type { ReviewTitle } from '$lib/import/job-types';
	import { addsText, filterTitles } from './review';

	// One kind's titles, each with a box to leave it out. `excluded` holds the unticked keys and is the
	// caller's, so the ticks outlive a new preview.
	let { label, titles, excluded }: { label: string; titles: ReviewTitle[]; excluded: SvelteSet<string> } =
		$props();

	let query = $state('');
	const searchable = $derived(titles.length > 20);
	const shown = $derived(searchable ? filterTitles(titles, query) : titles);
	const filtering = $derived(searchable && query.trim() !== '');
	const ticked = $derived(titles.reduce((a, r) => a + (excluded.has(r.key) ? 0 : 1), 0));

	function setShown(on: boolean) {
		for (const r of shown) {
			if (on) excluded.delete(r.key);
			else excluded.add(r.key);
		}
	}

	const dates = (r: ReviewTitle) => {
		const first = r.firstDate ?? r.lastDate;
		const last = r.lastDate ?? r.firstDate;
		if (!first || !last) return '';
		return first === last ? formatDate(first) : `${formatDate(first)} to ${formatDate(last)}`;
	};
</script>

<div class="space-y-2">
	<div class="flex flex-wrap items-center gap-2">
		<p class="mr-auto text-sm tabular-nums" role="status">
			{ticked.toLocaleString()} of {titles.length.toLocaleString()} ticked
		</p>
		<button
			type="button"
			class="btn btn-sm"
			aria-label="{filtering ? 'Tick all shown' : 'Tick all'}: {label}"
			disabled={!shown.length}
			onclick={() => setShown(true)}>{filtering ? 'Tick all shown' : 'Tick all'}</button
		>
		<button
			type="button"
			class="btn btn-sm"
			aria-label="{filtering ? 'Untick all shown' : 'Untick all'}: {label}"
			disabled={!shown.length}
			onclick={() => setShown(false)}>{filtering ? 'Untick all shown' : 'Untick all'}</button
		>
	</div>
	{#if searchable}
		<input
			class="input"
			type="search"
			placeholder="Filter by title"
			aria-label="Filter {label} by title"
			bind:value={query}
		/>
	{/if}
	{#if shown.length}
		<ul class="bg-bg divide-border max-h-[55dvh] divide-y overflow-y-auto rounded-[14px]" aria-label={label}>
			{#each shown as r (r.key)}
				<li class="row">
					<label class="flex cursor-pointer items-start gap-3 p-3">
						<input
							type="checkbox"
							class="mt-1 h-5 w-5 shrink-0 accent-[var(--accent)]"
							checked={!excluded.has(r.key)}
							onchange={(e) => {
								if (e.currentTarget.checked) excluded.delete(r.key);
								else excluded.add(r.key);
							}}
						/>
						<span class="bg-surface-2 block h-15 w-10 shrink-0 overflow-hidden rounded-lg" aria-hidden="true">
							<Cover src={r.imageUrl} loading="lazy" class="h-full w-full object-cover" />
						</span>
						<span class="block min-w-0 flex-1 text-sm break-words">
							<span class="block font-semibold">{r.title}{r.year ? ` (${r.year})` : ''}</span>
							{#if r.sourceTitle !== r.title}
								<span class="block text-xs text-muted">Netflix: {r.sourceTitle}</span>
							{/if}
							{#if dates(r)}<span class="block text-xs text-muted">{dates(r)}</span>{/if}
							<span class="mt-1 flex flex-wrap items-center gap-2 text-xs">
								{#if r.outcome === 'new'}<span class="badge">New</span>
								{:else if r.outcome === 'updated'}<span class="badge">Updated</span>{/if}
								<span>{addsText(r)}</span>
							</span>
						</span>
					</label>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-muted">No titles match that filter.</p>
	{/if}
</div>

<style>
	/* A long history is over a thousand rows: the ones scrolled out of sight are not laid out */
	.row {
		content-visibility: auto;
		contain-intrinsic-size: auto 6rem;
	}
</style>
