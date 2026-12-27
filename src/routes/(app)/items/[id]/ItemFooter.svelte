<script lang="ts">
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const item = $derived(data.item);
	const cat = $derived(data.category);
</script>

<div class="mt-8! flex flex-wrap items-center gap-2 border-t border-border pt-6">
	{#if cat.access === 'owner'}
		<a class="btn btn-ghost btn-sm min-h-11" href="/items/{item.id}/merge"
			><Icon name="link" size={14} /> Merge with…</a
		>
	{/if}
	{#if data.canDelete}
		<form
			method="POST"
			action="?/delete"
			use:enhance={({ cancel }) => {
				// Others who tracked it lose their progress too
				const what = data.household.length
					? 'its photos and everyone’s logs and progress'
					: 'all its logs and photos';
				if (!confirm(`Delete “${item.title}” and ${what}? This cannot be undone.`)) cancel();
			}}
		>
			<button class="btn btn-ghost btn-sm min-h-11 text-danger"
				><Icon name="trash" size={14} /> Delete item</button
			>
		</form>
	{:else}
		<p class="w-full text-sm text-muted">
			{data.household.length ? 'Others have' : 'Someone this list was shared with before has'} tracked this, so
			only {cat.ownerName} can delete it.
		</p>
	{/if}
</div>
