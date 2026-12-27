<script lang="ts">
	import { formatFieldValue } from '$lib/fields';
	import { imageSrc } from '$lib/images';
	import { headline, standings } from '$lib/plays';
	import Icon from '$lib/components/Icon.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import Stamp from '$lib/components/Stamp.svelte';
	import { ownPlace, writtenLogs } from './item-page';
	import type { PageData } from './$types';

	// One game night, shown once for the household, with what each person added to their log of it
	let {
		play,
		meId,
		ownLogId,
		logFields,
		onopenimage
	}: {
		play: PageData['plays'][number];
		meId: number;
		ownLogId: number | null;
		logFields: PageData['logFields'];
		onopenimage: (src: string | null) => void;
	} = $props();

	const written = $derived(writtenLogs(play, logFields));
</script>

<li class="scroll-mt-20 p-4" id={ownLogId ? `log-${ownLogId}` : `play-${play.id}`}>
	<div class="flex items-start gap-2">
		<div class="min-w-0 flex-1 break-words">
			<p class="flex min-h-8 items-center"><Stamp date={play.date} class="text-[22px]" /></p>
			<p class="font-semibold">{headline(play, meId)}</p>
			{#each standings(play, meId) as line, i (i)}
				<p class="text-sm">{line}</p>
			{/each}
			{#if play.place}
				<p class="mt-1 flex items-center gap-1 text-sm text-muted">
					<Icon name="pin" size={14} class="shrink-0" />
					<span class="min-w-0">{play.place}</span>
				</p>
			{/if}
		</div>
		{#if play.canEdit}
			<a href="/items/{play.itemId}/play?edit={play.id}" class="btn btn-ghost min-h-11 shrink-0 px-3 text-xs"
				>Edit game</a
			>
		{/if}
	</div>

	{#each written as l (l.id)}
		<div class="mt-3 border-t-2 border-bg pt-3 text-sm break-words">
			<div class="flex items-center gap-2">
				<span class="min-w-0 flex-1 font-medium">{l.userId === meId ? 'You' : l.name}</span>
				<ScoreBlock value={l.rating} size="sm" />
			</div>
			{#if ownPlace(l, play)}
				<p class="mt-1 flex items-center gap-1 text-muted">
					<Icon name="pin" size={14} class="shrink-0" />
					<span class="min-w-0">{l.location}</span>
				</p>
			{/if}
			{#if l.sealed}
				<p class="mt-1 flex items-center gap-1 text-muted">
					<Icon name="lock" size={14} class="shrink-0" /> Rating and notes sealed
				</p>
			{/if}
			{#each logFields.filter((f) => l.custom[f.key] !== undefined && l.custom[f.key] !== '') as f (f.key)}
				<p class="mt-1">
					<span class="text-muted">{f.label}:</span>
					<span class="whitespace-pre-line">{formatFieldValue(f, l.custom[f.key])}</span>
				</p>
			{/each}
			{#if l.notes}<p class="mt-1 whitespace-pre-line">{l.notes}</p>{/if}
			{#if l.price !== null}
				<p class="mt-1 text-xs text-muted">Price paid: {l.price}</p>
			{/if}
			{#if l.images.length}
				<div class="mt-2 flex flex-wrap gap-2">
					{#each l.images as img, i (i)}
						<button
							type="button"
							class="h-20 w-20 overflow-hidden rounded-[10px] bg-surface-2"
							aria-label="View photo"
							onclick={() => onopenimage(imageSrc(img, 'full'))}
						>
							<img src={imageSrc(img)} alt="" loading="lazy" class="h-full w-full object-cover" />
						</button>
					{/each}
				</div>
			{/if}
		</div>
	{/each}

	{#if ownLogId}
		<a href="/logs/{ownLogId}/edit" class="btn btn-sm mt-3 min-h-11" aria-label="Edit log">
			<Icon name="edit" size={14} /> Your rating and notes
		</a>
	{/if}
</li>
