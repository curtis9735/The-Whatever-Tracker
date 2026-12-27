<script lang="ts">
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { categoryVars } from '$lib/kinds';
	import { openSearch } from '$lib/search-ui.svelte';

	let { data } = $props();
	// Lists shared with the viewer only to view can't take new items
	const lists = $derived(data.categories.filter((c) => c.access !== 'view'));
</script>

<svelte:head><title>Add · The Whatever Tracker</title></svelte:head>

<h1 class="mb-5 font-display text-3xl font-extrabold tracking-tight">Add something</h1>

<div class="mb-8 grid grid-cols-1 gap-3 sm:grid-cols-2">
	<button class="card flex items-center gap-4 p-4 text-left hover:bg-surface-2" onclick={openSearch}>
		<span class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-accent text-accent-fg">
			<Icon name="search" size={24} />
		</span>
		<span>
			<span class="block font-medium">Search & add</span>
			<span class="text-sm text-muted">Movies, shows, games, board games, artists…</span>
		</span>
	</button>
	<a href="/add/scan" class="card flex items-center gap-4 p-4 hover:bg-surface-2">
		<span class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-accent text-accent-fg">
			<Icon name="barcode" size={24} />
		</span>
		<span>
			<span class="block font-medium">Scan a barcode</span>
			<span class="text-sm text-muted">Bottles, sauces, snacks…</span>
		</span>
	</a>
</div>

<h2 class="mb-3 font-display text-xl font-bold">Or add by hand to…</h2>
{#if lists.length}
	<div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
		{#each lists as c (c.id)}
			<a
				href="/items/new?category={c.slug}"
				class="cat-fill flex min-h-24 flex-col justify-between gap-3 rounded-[18px] p-4 hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
				style={categoryVars(c.color)}
			>
				<span class="flex items-start justify-between gap-2">
					<ListIcon icon={c.icon} size={28} />
					<span class="font-display text-lg font-bold tabular-nums">{c.itemCount}</span>
				</span>
				<span class="min-w-0">
					<span class="line-clamp-2 font-display text-lg leading-snug font-bold break-words">{c.name}</span>
					{#if c.ownerName}<span class="block truncate text-xs">{c.ownerName}'s</span>{/if}
				</span>
			</a>
		{/each}
	</div>
{:else}
	<a class="btn btn-primary" href="/categories/new">Create a list first</a>
{/if}
