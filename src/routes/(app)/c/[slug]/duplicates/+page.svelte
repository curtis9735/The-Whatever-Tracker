<script lang="ts">
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import { imageSrc } from '$lib/images';
	import { formatRating } from '$lib/ratings';

	let { data, form } = $props();
	const cat = $derived(data.category);
	let busy = $state(false);

	function summary(i: (typeof data.groups)[number][number]) {
		const status = cat.statuses.find((s) => s.key === i.status)?.label;
		return [
			`${i.logs} ${i.logs === 1 ? 'log' : 'logs'}`,
			i.photos ? `${i.photos} ${i.photos === 1 ? 'photo' : 'photos'}` : null,
			i.rating !== null ? `rated ${formatRating(i.rating)}` : null,
			status ?? null
		]
			.filter(Boolean)
			.join(' · ');
	}

	const groupKey = (g: (typeof data.groups)[number]) => g.map((i) => i.id).join('-');
</script>

<svelte:head><title>Find duplicates · {cat.name} · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-3xl space-y-6">
	<div>
		<a
			href="/categories/{cat.slug}/edit"
			class="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-fg"
		>
			<Icon name="chevron-left" size={16} />
			{cat.icon}
			{cat.name} settings
		</a>
		<h1 class="text-2xl font-semibold tracking-tight">Find duplicates in {cat.icon} {cat.name}</h1>
		<p class="mt-1 text-sm text-muted">
			Items with the same name. Ones linked to different entries (say, two films called Dune) aren't offered.
		</p>
	</div>

	{#if form?.merged}<p class="ok-box" role="status">{form.merged}</p>{/if}
	{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}

	{#if !data.groups.length}
		<div class="card p-6 text-center text-sm text-muted">
			No duplicates found.
			<div class="mt-3"><a class="btn" href="/c/{cat.slug}">Back to {cat.name}</a></div>
		</div>
	{:else}
		{#each data.groups as group (groupKey(group))}
			<form
				method="POST"
				action="?/merge"
				class="card space-y-3 p-4 sm:p-5"
				use:enhance={({ cancel, action, formData }) => {
					if (action.search === '?/merge') {
						const keep = group.find((i) => i.id === Number(formData.get('keep')));
						const others = group.length - 1;
						if (
							!confirm(
								`Merge ${others === 1 ? 'the other item' : `the other ${others} items`} into “${keep?.title}”? The extra ${others === 1 ? 'copy is' : 'copies are'} deleted. This cannot be undone.`
							)
						)
							return cancel();
					}
					busy = true;
					return async ({ update }) => {
						await update();
						busy = false;
					};
				}}
			>
				<input type="hidden" name="title" value={group[0].title} />
				{#each group as i (i.id)}
					<input type="hidden" name="ids" value={i.id} />
				{/each}
				<fieldset class="space-y-2">
					<legend class="sr-only">Which one to keep</legend>
					{#each group as i, n (i.id)}
						{@const src = imageSrc(i.cover)}
						<label
							class="flex cursor-pointer items-center gap-3 rounded-xl border border-border p-3 has-[:checked]:border-accent has-[:checked]:bg-accent-soft"
						>
							<input type="radio" name="keep" value={i.id} checked={n === 0} class="shrink-0" />
							<span
								class="flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-surface-2"
							>
								{#if src}<img {src} alt="" class="h-full w-full object-cover" />{:else}<span
										aria-hidden="true">{cat.icon}</span
									>{/if}
							</span>
							<span class="min-w-0 flex-1">
								<span class="block truncate font-medium">{i.title}</span>
								{#if i.subtitle}<span class="block truncate text-sm text-muted">{i.subtitle}</span>{/if}
								<span class="block text-xs text-muted">{summary(i)}</span>
							</span>
							<a
								href="/items/{i.id}"
								class="btn btn-ghost btn-sm shrink-0"
								target="_blank"
								rel="noopener"
								onclick={(e) => e.stopPropagation()}>Open</a
							>
						</label>
					{/each}
				</fieldset>
				<p class="text-xs text-muted">
					Keep the selected one. Its details win; the other’s logs, photos, tags, check-ins and everyone’s
					ratings move over. Blank details get filled in.
				</p>
				<div class="flex flex-wrap gap-2">
					<button class="btn btn-primary" disabled={busy}>
						<Icon name="check" size={16} /> Merge
					</button>
					<button class="btn" formaction="?/dismiss" disabled={busy}>Not duplicates</button>
				</div>
			</form>
		{/each}
	{/if}
</div>
