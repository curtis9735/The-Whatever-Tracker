<script lang="ts">
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';

	let { data, form } = $props();
	const item = $derived(data.item);
	const cat = $derived(data.category);
</script>

<svelte:head><title>Merge “{item.title}” · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-2xl space-y-6">
	<div>
		<a href="/items/{item.id}" class="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
			<Icon name="chevron-left" size={16} />
			{item.title}
		</a>
		<h1 class="text-2xl font-semibold tracking-tight">Merge with another item</h1>
		<p class="mt-1 text-sm text-muted">
			“{item.title}” stays. Pick the other {cat.icon}
			{cat.name} item to fold into it: its logs, photos, tags, watched episodes and everyone’s ratings move over,
			blank details get filled in, and then it is deleted.
		</p>
	</div>

	{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}

	<form method="GET" class="flex gap-2">
		<input
			class="input min-w-0 flex-1"
			name="q"
			value={data.q}
			placeholder="Search {cat.name} by title"
			aria-label="Search by title"
		/>
		<button class="btn"><Icon name="search" size={16} /> Search</button>
	</form>

	{#if !data.candidates.length}
		<p class="card p-5 text-sm text-muted">
			{data.q ? 'Nothing matches that.' : 'No items with the same name. Search for the one to merge.'}
		</p>
	{:else}
		<ul class="space-y-2">
			{#each data.candidates as c (c.id)}
				<li class="card flex items-center gap-3 p-3">
					<div class="min-w-0 flex-1">
						<p class="truncate font-medium">{c.title}</p>
						<p class="truncate text-xs text-muted">
							{[c.subtitle, `${c.logs} ${c.logs === 1 ? 'log' : 'logs'}`, c.sameName ? 'same name' : null]
								.filter(Boolean)
								.join(' · ')}
						</p>
					</div>
					<form
						method="POST"
						action="?/merge"
						use:enhance={({ cancel }) => {
							if (
								!confirm(
									`Merge “${c.title}” into “${item.title}”? “${c.title}” is deleted and its logs, photos and progress move to “${item.title}”. This cannot be undone.`
								)
							)
								cancel();
						}}
					>
						<input type="hidden" name="drop" value={c.id} />
						<button class="btn btn-sm">Merge</button>
					</form>
				</li>
			{/each}
		</ul>
	{/if}
</div>
