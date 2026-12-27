<script lang="ts">
	import { enhance } from '$app/forms';
	import { PROVIDER_LABELS } from '$lib/kinds';
	import Icon from '$lib/components/Icon.svelte';
	import { isUrl, type ItemMeta } from './item-page';
	import type { PageData } from './$types';

	let {
		item,
		meta,
		descriptionFromSource,
		hasLogs,
		canEdit
	}: {
		item: PageData['item'];
		meta: ItemMeta;
		descriptionFromSource: boolean;
		hasLogs: boolean;
		canEdit: boolean;
	} = $props();

	let busy = $state(false);
</script>

<!-- Open when there's nothing else to read yet, or when it's a short hand-written description;
     long text from a source (a film's plot, an artist's bio) starts folded once there are logs -->
<details
	class="group card p-4"
	open={!hasLogs || (!descriptionFromSource && (item.description?.length ?? 0) <= 400)}
>
	<summary
		class="flex min-h-9 cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden"
	>
		<span class="min-w-0 flex-1">
			<span class="font-display text-lg font-bold">Description</span>
			{#if descriptionFromSource && item.provider}
				<span class="text-sm text-muted">{` · from ${PROVIDER_LABELS[item.provider]}`}</span>
			{/if}
		</span>
		<Icon name="chevron-down" size={18} class="shrink-0 text-muted group-open:rotate-180" />
	</summary>
	{#if meta?.genres?.length}
		<div class="mt-3 flex flex-wrap gap-1">
			{#each meta.genres as g (g)}<span class="badge">{g}</span>{/each}
		</div>
	{/if}
	{#if item.description}<p class="mt-3 text-[15px] leading-relaxed break-words whitespace-pre-line">
			{item.description}
		</p>{/if}
	{#if meta?.facts?.length}
		<dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
			{#each meta.facts as f (f.label)}
				<dt class="text-muted">{f.label}</dt>
				<dd class="break-words">
					{#if isUrl(f.value)}
						<a class="underline" href={f.value} target="_blank" rel="noopener noreferrer"
							>{f.value.replace(/^https?:\/\//, '')}</a
						>
					{:else}{f.value}{/if}
				</dd>
			{/each}
		</dl>
	{/if}
	<div class="mt-4 flex flex-wrap gap-2">
		{#if canEdit}
			<a class="btn btn-sm min-h-11" href="/items/{item.id}/edit#description">
				<Icon name="edit" size={14} /> Edit description
			</a>
		{/if}
		{#if item.externalUrl}
			<a class="btn btn-sm min-h-11" href={item.externalUrl} target="_blank" rel="noopener noreferrer">
				<Icon name="external" size={14} /> Open source page
			</a>
		{/if}
		{#if canEdit && item.provider && PROVIDER_LABELS[item.provider]}
			<form
				method="POST"
				action="?/refresh"
				use:enhance={() => {
					busy = true;
					return async ({ update }) => {
						await update();
						busy = false;
					};
				}}
			>
				<button class="btn btn-sm min-h-11" disabled={busy}
					><Icon name="refresh" size={14} /> {busy ? 'Refreshing…' : 'Refresh details'}</button
				>
			</form>
		{/if}
	</div>
</details>
