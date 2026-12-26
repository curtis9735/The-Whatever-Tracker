<script lang="ts">
	import { formatDate } from '$lib/dates';
	import { formatFieldValue } from '$lib/fields';
	import { imageSrc } from '$lib/images';
	import { headline, standings } from '$lib/plays';
	import Icon from '$lib/components/Icon.svelte';
	import Rating from '$lib/components/Rating.svelte';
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

<li class="relative scroll-mt-20" id={ownLogId ? `log-${ownLogId}` : `play-${play.id}`}>
	<span class="absolute top-1.5 -left-[27px] h-3 w-3 rounded-full border-2 border-bg bg-accent"></span>
	<div class="card p-4">
		<div class="flex items-start gap-2">
			<div class="min-w-0 flex-1 break-words">
				<p class="font-medium">{formatDate(play.date)}{' · '}{headline(play, meId)}</p>
				{#each standings(play, meId) as line, i (i)}
					<p class="text-sm">{line}</p>
				{/each}
				{#if play.place}
					<p class="flex items-center gap-1 text-sm text-muted">
						<Icon name="pin" size={14} class="shrink-0" />
						<span class="min-w-0">{play.place}</span>
					</p>
				{/if}
			</div>
			{#if play.canEdit}
				<a
					href="/items/{play.itemId}/play?edit={play.id}"
					class="btn btn-ghost min-h-11 shrink-0 px-3 text-xs">Edit game</a
				>
			{/if}
		</div>

		{#each written as l (l.id)}
			<div class="mt-3 border-t border-border pt-3 text-sm break-words">
				<div class="flex items-center gap-2">
					<span class="min-w-0 flex-1 font-medium">{l.userId === meId ? 'You' : l.name}</span>
					<Rating value={l.rating} />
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
								class="h-20 w-20 overflow-hidden rounded-lg bg-surface-2"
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
	</div>
</li>
