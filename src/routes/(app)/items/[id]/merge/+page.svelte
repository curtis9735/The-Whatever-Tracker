<script lang="ts">
	import Cover from '$lib/components/Cover.svelte';
	import BackLink from '$lib/components/BackLink.svelte';
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import { categoryVars } from '$lib/kinds';

	let { data, form } = $props();
	const item = $derived(data.item);
	const cat = $derived(data.category);
</script>

<svelte:head><title>Merge “{item.title}” · The Whatever Tracker</title></svelte:head>

{#snippet cover(src: string | null)}
	<div
		class="cat-fill flex h-[74px] w-[54px] shrink-0 items-center justify-center overflow-hidden rounded-[10px]"
	>
		<Cover {src} class="h-full w-full object-cover">
			<ListIcon icon={cat.icon} size={26} />
		</Cover>
	</div>
{/snippet}

<div class="mx-auto max-w-2xl space-y-6" style={categoryVars(cat.color)}>
	<div>
		<BackLink href="/items/{item.id}" class="mb-3">{item.title}</BackLink>
		<h1 class="text-[1.75rem] leading-tight font-extrabold tracking-tight">Merge with another item</h1>
		<p class="text-muted mt-1 text-sm break-words">
			“{item.title}” stays. Pick the other {cat.name} item to fold into it: its logs, photos, tags, watched episodes
			and everyone’s ratings move over, blank details get filled in, and then it is deleted.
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

	<section>
		<h2 class="section-title mb-3">Stays</h2>
		<div class="card flex items-center gap-3.5 p-3">
			{@render cover(item.imageUrl)}
			<div class="min-w-0 flex-1">
				<p class="font-semibold break-words">{item.title}</p>
				{#if item.subtitle}<p class="text-xs break-words text-muted">{item.subtitle}</p>{/if}
			</div>
			<ScoreBlock value={item.rating} />
		</div>
	</section>

	<section>
		<h2 class="section-title mb-3">Folds into it</h2>
		{#if !data.candidates.length}
			<p class="card p-4 text-sm text-muted">
				{data.q ? 'Nothing matches that.' : 'No items with the same name. Search for the one to merge.'}
			</p>
		{:else}
			<ul class="card divide-y-2 divide-bg">
				{#each data.candidates as c (c.id)}
					<li class="flex flex-wrap items-center gap-3.5 p-3">
						{@render cover(c.imageUrl)}
						<div class="min-w-0 flex-1">
							<p class="font-semibold break-words">{c.title}</p>
							<p class="text-xs break-words text-muted">
								{[c.subtitle, `${c.logs} ${c.logs === 1 ? 'log' : 'logs'}`, c.sameName ? 'same name' : null]
									.filter(Boolean)
									.join(' · ')}
							</p>
						</div>
						<ScoreBlock value={c.rating} />
						<form
							class="max-sm:w-full"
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
							<button class="btn w-full">Merge</button>
						</form>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>
