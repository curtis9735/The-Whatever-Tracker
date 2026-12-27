<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import MetadataMatch from '$lib/components/MetadataMatch.svelte';
	import type { SearchResult } from '$lib/types';
	import type { ActionData } from './$types';

	let {
		matchKinds,
		linkSources,
		title,
		form
	}: { matchKinds: string[]; linkSources: string; title: string; form: ActionData } = $props();

	let busy = $state(false);
	let linkOpen = $state(false);
	// Starts as the item's title, then belongs to the user
	let linkQuery = $state(untrack(() => title));
	let linkMatch = $state<SearchResult | null>(null);
</script>

<section class="card p-4">
	{#if !linkOpen}
		<div class="flex flex-wrap items-center gap-3">
			<p class="flex-1 text-sm text-muted">No poster or details yet.</p>
			<button class="btn btn-primary btn-sm min-h-11" onclick={() => (linkOpen = true)}>
				<Icon name="search" size={14} /> Find details on {linkSources}
			</button>
		</div>
	{:else}
		<form
			method="POST"
			action="?/link"
			class="space-y-3"
			use:enhance={() => {
				busy = true;
				return async ({ result, update }) => {
					await update();
					busy = false;
					if (result.type === 'success') linkOpen = false;
				};
			}}
		>
			<div>
				<label class="label" for="link-query">Look up</label>
				<input class="input" id="link-query" bind:value={linkQuery} autocomplete="off" />
			</div>
			<MetadataMatch kinds={matchKinds} query={linkQuery} bind:selected={linkMatch} />
			<div class="flex gap-2">
				<button class="btn btn-primary btn-sm min-h-11" disabled={!linkMatch || busy}>
					{busy ? 'Loading details…' : 'Use this match'}
				</button>
				<button type="button" class="btn btn-sm min-h-11" onclick={() => (linkOpen = false)}>Cancel</button>
			</div>
		</form>
	{/if}
	{#if form?.linkError}
		<p class="error-box mt-3" role="alert">
			{form.linkError}
			{#if 'existingId' in form && form.existingId}
				<a class="font-medium underline" href="/items/{form.existingId}">Open it</a>
			{/if}
		</p>
	{/if}
</section>
