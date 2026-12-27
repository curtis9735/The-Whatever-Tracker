<script lang="ts">
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { categoryVars } from '$lib/kinds';

	let { data } = $props();
	// The viewer's own lists (in their order), then the ones others share with them
	const own = $derived(data.categories.filter((c) => c.access === 'owner'));
	const shared = $derived(data.categories.filter((c) => c.access !== 'owner'));
	// Focus and buttons on a color block are drawn in its ink, so they read on every list color
	const ring = 'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-current';
	const control = `inline-flex min-h-10 items-center justify-center rounded-[14px] bg-black/15 text-sm font-semibold hover:bg-black/25 disabled:cursor-not-allowed disabled:opacity-40 ${ring}`;
</script>

<svelte:head><title>Lists · The Whatever Tracker</title></svelte:head>

<div class="mb-5 flex items-center justify-between gap-3">
	<h1 class="font-display text-3xl font-extrabold tracking-tight">Your lists</h1>
	<a href="/categories/new" class="btn btn-primary"><Icon name="plus" size={18} /> New list</a>
</div>

{#if own.length === 0}
	<div class="card p-8 text-center">
		<p class="mb-4 text-sm text-muted">No lists yet.</p>
		<a href="/categories/new" class="btn btn-primary"><Icon name="plus" size={18} /> New list</a>
	</div>
{:else}
	<ul class="space-y-2">
		{#each own as c, i (c.id)}
			<li class="cat-fill rounded-[18px] p-2 sm:flex sm:items-center sm:gap-2" style={categoryVars(c.color)}>
				<a
					href="/c/{c.slug}"
					class="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-[14px] p-2 {ring}"
				>
					<ListIcon icon={c.icon} size={30} class="shrink-0" />
					<span class="min-w-0 flex-1">
						<span class="line-clamp-2 font-display text-lg leading-snug font-bold break-words">{c.name}</span>
						<span class="flex flex-wrap items-center gap-2 text-sm">
							{`${c.itemCount} ${c.itemCount === 1 ? 'item' : 'items'}`}
							{#if c.sharedWith > 0}
								<span
									class="inline-flex items-center gap-1 rounded-lg bg-black/15 px-2 py-0.5 text-xs font-medium"
									title="Shared with {c.sharedWith} {c.sharedWith === 1 ? 'person' : 'people'}"
								>
									<Icon name="users" size={12} /> Shared
								</span>
							{/if}
						</span>
					</span>
				</a>
				<div class="flex items-center justify-end gap-1">
					<form method="POST" action="?/move" use:enhance class="flex gap-1">
						<input type="hidden" name="id" value={c.id} />
						<button
							name="dir"
							value="up"
							class="{control} w-10"
							disabled={i === 0}
							aria-label="Move {c.name} up"
						>
							<Icon name="chevron-up" size={18} />
						</button>
						<button
							name="dir"
							value="down"
							class="{control} w-10"
							disabled={i === own.length - 1}
							aria-label="Move {c.name} down"
						>
							<Icon name="chevron-down" size={18} />
						</button>
					</form>
					<a href="/categories/{c.slug}/edit" class="{control} px-3">List settings</a>
				</div>
			</li>
		{/each}
	</ul>
{/if}

{#if shared.length}
	<h2 class="mt-8 mb-3 font-display text-xl font-bold">Shared with you</h2>
	<ul class="space-y-2">
		{#each shared as c (c.id)}
			<li class="cat-fill rounded-[18px] p-2 sm:flex sm:items-center sm:gap-2" style={categoryVars(c.color)}>
				<a
					href="/c/{c.slug}"
					class="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-[14px] p-2 {ring}"
				>
					<ListIcon icon={c.icon} size={30} class="shrink-0" />
					<span class="min-w-0">
						<span class="line-clamp-2 font-display text-lg leading-snug font-bold break-words">{c.name}</span>
						<span class="block text-sm">
							{`${c.ownerName}'s · ${c.itemCount} ${c.itemCount === 1 ? 'item' : 'items'} · ${c.access === 'edit' ? 'Can edit' : 'Can view'}`}
						</span>
					</span>
				</a>
				<div class="flex justify-end">
					<a href="/categories/{c.slug}/edit" class="{control} px-3">List settings</a>
				</div>
			</li>
		{/each}
	</ul>
{/if}
