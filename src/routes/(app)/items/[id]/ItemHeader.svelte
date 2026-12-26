<script lang="ts">
	import { enhance } from '$app/forms';
	import CheckInButton from '$lib/components/CheckInButton.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import Rating from '$lib/components/Rating.svelte';
	import { runtimeFromFacts } from '$lib/watching';
	import type { ItemMeta } from './item-page';
	import type { PageData } from './$types';

	let {
		data,
		meta,
		shared,
		canEdit,
		showCheckIn
	}: {
		data: PageData;
		meta: ItemMeta;
		shared: boolean;
		canEdit: boolean;
		/** A movie that isn't being watched right now */
		showCheckIn: boolean;
	} = $props();

	const item = $derived(data.item);
	const cat = $derived(data.category);
	// The rating shown is the average of the viewer's own rated logs (kept up to date by the server)
	const ratedLogs = $derived(data.logs.filter((l) => l.rating !== null).length);
</script>

<div class="flex items-start gap-3">
	<div class="min-w-0 flex-1">
		<h1 class="text-2xl leading-tight font-semibold tracking-tight sm:text-3xl">{item.title}</h1>
		{#if item.subtitle}<p class="mt-1 text-muted">{item.subtitle}</p>{/if}
	</div>
	<form method="POST" action="?/favorite" use:enhance>
		<button
			class="btn btn-ghost btn-icon {item.favorite ? 'text-rose-500' : 'text-muted'}"
			aria-label={item.favorite ? 'Remove from favorites' : 'Add to favorites'}
			aria-pressed={item.favorite}
		>
			<Icon name="heart" filled={item.favorite} />
		</button>
	</form>
	<!-- View only: the edit page has just their own status and favorite -->
	<a
		href="/items/{item.id}/edit"
		class="btn btn-ghost btn-icon"
		aria-label={canEdit ? 'Edit' : 'Edit your progress'}
		title={canEdit ? undefined : 'Your progress'}><Icon name="edit" /></a
	>
</div>

<div class="mt-4 flex flex-wrap items-center gap-3">
	<form method="POST" action="?/status" use:enhance>
		<select
			name="status"
			class="input min-h-9 w-auto rounded-full py-0 pr-8 text-sm font-medium"
			aria-label="Status"
			onchange={(e) => (e.currentTarget as HTMLSelectElement).form?.requestSubmit()}
		>
			{#each cat.statuses as s (s.key)}<option value={s.key} selected={item.status === s.key}
					>{s.label}</option
				>{/each}
			{#if !item.status}<option value="" selected disabled>No status</option>{/if}
		</select>
	</form>
	{#if !shared}
		<!-- Not editable: it is the average of the ratings on the viewer's own logs -->
		<span
			class="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-sm"
			title="Rating comes from your logs: it is the average of the ratings on them"
		>
			{#if item.rating !== null}
				<Rating value={item.rating} />
				<span class="text-xs text-muted">{ratedLogs > 1 ? `· avg of ${ratedLogs}` : '· 1 rating'}</span>
			{:else}
				<span class="text-muted">No rating yet</span>
			{/if}
		</span>
		<span class="text-sm text-muted">{data.logs.length} {data.logs.length === 1 ? 'log' : 'logs'}</span>
	{/if}
	{#if showCheckIn}
		<!-- Keyed: another film doesn't inherit this one's "you're watching something else" question -->
		{#key item.id}
			<CheckInButton itemId={item.id} minutes={runtimeFromFacts(meta?.facts)} cls="btn btn-primary btn-sm" />
		{/key}
	{/if}
</div>
