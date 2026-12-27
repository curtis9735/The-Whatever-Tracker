<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import ItemForm from '$lib/components/ItemForm.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { categoryVars } from '$lib/kinds';
	import { PROGRESS_KEYS } from '$lib/episodes';
	import { unsavedChanges } from '$lib/unsaved.svelte';

	let { data, form } = $props();
	const cat = $derived(data.target.category);
	// On a shared list, status and favorite are each person's own
	const shared = $derived(cat.access !== 'owner' || cat.sharedWith > 0);
	let busy = $state(false);
	// Only one of the two forms below is on the page
	let formEl = $state<HTMLFormElement>();
	const unsaved = unsavedChanges(() => formEl);
</script>

<svelte:head
	><title>{data.canEdit ? 'Edit' : 'Your progress ·'} {data.item.title} · The Whatever Tracker</title
	></svelte:head
>

<div class="mx-auto max-w-2xl" style={categoryVars(cat.color)}>
	{#if data.canEdit}
		{@render header('Edit details', cat.name)}

		{#if data.lists.length > 1}
			<div class="mb-5">
				<label class="label" for="move">List</label>
				<select
					class="input"
					id="move"
					value={cat.id}
					onchange={async (e) => {
						const el = e.currentTarget as HTMLSelectElement;
						await goto(`?move=${el.value}`, { replaceState: true, noScroll: true });
						// Staying (unsaved changes) leaves the menu on the other list: show the one really in use
						el.value = String(cat.id);
					}}
				>
					{#each data.lists as c (c.id)}<option value={c.id}>{c.icon} {c.name}</option>{/each}
				</select>
				{#if cat.id !== data.item.categoryId}
					<p class="hint">
						Saving moves this item to {cat.name}. A status {cat.name} doesn't have becomes its closest one, for
						everyone who has tracked it.
					</p>
				{/if}
			</div>
		{/if}

		<form
			method="POST"
			class="space-y-6"
			bind:this={formEl}
			use:enhance={() => {
				busy = true;
				unsaved.markSaving();
				return async ({ update }) => {
					await update({ reset: false });
					busy = false;
					unsaved.doneSaving();
				};
			}}
		>
			<input type="hidden" name="categoryId" value={cat.id} />
			{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}
			{#if shared}
				<p class="hint">
					Status and favorite are just yours. Everything else, the description included, changes the item for
					everyone with this list.
				</p>
			{/if}
			{#key cat.id}
				<ItemForm
					category={cat}
					itemFields={data.hideProgress
						? data.target.itemFields.filter((f) => !PROGRESS_KEYS.includes(f.key))
						: data.target.itemFields}
					allTags={data.allTags}
					values={{ ...data.item, tags: data.tags }}
					allowNoStatus={!data.item.status}
				/>
			{/key}
			<div class="sticky-actions">
				<div class="card flex flex-wrap items-center gap-3 bg-bg p-3 shadow-lg">
					<button class="btn btn-primary flex-1 sm:flex-none" disabled={busy}
						>{busy ? 'Saving…' : 'Save changes'}</button
					>
					<a class="btn" href="/items/{data.item.id}">Cancel</a>
					{#if unsaved.dirty}<p class="text-sm text-muted">You have unsaved changes.</p>{/if}
				</div>
			</div>
		</form>
	{:else}
		<!-- Shared to view: the item stays as it is; this is the viewer's own progress -->
		{@render header('Your progress', data.item.title)}

		<form
			method="POST"
			class="space-y-4 rounded-[18px] bg-surface p-4 sm:p-5"
			bind:this={formEl}
			use:enhance={() => {
				busy = true;
				unsaved.markSaving();
				return async ({ update }) => {
					await update({ reset: false });
					busy = false;
					unsaved.doneSaving();
				};
			}}
		>
			{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}
			<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
				<div>
					<label class="label" for="status">Status</label>
					<select class="input" id="status" name="status" value={data.item.status ?? ''}>
						{#if !data.item.status}<option value="">No status</option>{/if}
						{#each cat.statuses as s (s.key)}<option value={s.key}>{s.label}</option>{/each}
					</select>
				</div>
				<div class="flex items-end">
					<label class="flex min-h-11 items-center gap-2 text-sm">
						<input
							type="checkbox"
							name="favorite"
							class="h-5 w-5 accent-[var(--accent)]"
							checked={data.item.favorite}
						/>
						Favorite
					</label>
				</div>
			</div>
			<p class="hint">
				{cat.ownerName} shared this list with you to view, so only your own progress changes here.
			</p>
			<div class="flex gap-3">
				<button class="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
				<a class="btn" href="/items/{data.item.id}">Cancel</a>
			</div>
		</form>
	{/if}
</div>

{#snippet header(heading: string, sub: string)}
	<div class="cat-fill mb-5 flex items-center justify-between gap-4 rounded-[18px] px-5 py-4">
		<div class="min-w-0">
			<h1 class="font-display text-3xl font-extrabold tracking-tight">{heading}</h1>
			<p class="mt-1 break-words">{sub}</p>
		</div>
		<ListIcon icon={cat.icon} size={40} class="shrink-0" />
	</div>
{/snippet}
