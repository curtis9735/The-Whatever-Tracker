<script lang="ts">
	import { enhance } from '$app/forms';
	import Cover from '$lib/components/Cover.svelte';
	import BackLink from '$lib/components/BackLink.svelte';
	import ColorHeader from '$lib/components/ColorHeader.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { formatPoints, toDisplay } from '$lib/ratings';
	import type { PageData } from './$types';

	let {
		data,
		shared,
		shareHint,
		canEdit,
		coverSrc,
		oncover,
		photosOpen,
		onphotos
	}: {
		data: PageData;
		shared: boolean;
		/** Whose list this is, or who it is shared with */
		shareHint: string | null;
		canEdit: boolean;
		coverSrc: string | null;
		/** Opens the cover as a photo */
		oncover: () => void;
		photosOpen: boolean;
		/** Shows or hides the photo gallery */
		onphotos: () => void;
	} = $props();

	const item = $derived(data.item);
	const cat = $derived(data.category);
	// The rating shown is the average of the viewer's own rated logs (kept up to date by the server)
	const ratedLogs = $derived(data.logs.filter((l) => l.rating !== null).length);
	const score = $derived(toDisplay(item.rating));

	// Long titles, and long single words, step down so they sit well beside the cover on a narrow phone
	const titleSize = $derived.by(() => {
		const longest = Math.max(...item.title.split(/\s+/).map((w) => w.length));
		if (item.title.length > 40 || longest > 11) return 'text-[22px] sm:text-4xl';
		if (item.title.length > 16 || longest > 8) return 'text-[28px] sm:text-4xl';
		return 'text-[40px] sm:text-5xl';
	});

	const iconButton =
		'flex h-11 min-w-11 items-center justify-center rounded-2xl transition hover:bg-(--cat-ink)/15 active:scale-95';
</script>

<ColorHeader color={cat.color}>
	<div class="mx-auto w-full max-w-3xl">
		<div class="flex items-center gap-1">
			<BackLink href="/c/{cat.slug}" class="mr-auto min-h-11 min-w-0">
				<span class="truncate">{cat.name}</span>
			</BackLink>
			<button
				type="button"
				class="{iconButton} gap-1.5 px-2.5 text-sm font-bold {photosOpen ? 'bg-(--cat-ink)/15' : ''}"
				onclick={onphotos}
				aria-expanded={photosOpen}
				aria-label="Photos ({data.images.length})"
			>
				<Icon name="image" size={23} />
				{#if data.images.length}<span>{data.images.length}</span>{/if}
			</button>
			<form method="POST" action="?/favorite" use:enhance>
				<button
					class={iconButton}
					aria-label={item.favorite ? 'Remove from favorites' : 'Add to favorites'}
					aria-pressed={item.favorite}
				>
					<Icon name="heart" size={24} filled={item.favorite} />
				</button>
			</form>
			<!-- View only: the edit page has just their own status and favorite -->
			<a
				href="/items/{item.id}/edit"
				class="{iconButton} -mr-2.5"
				aria-label={canEdit ? 'Edit' : 'Edit your progress'}
				title={canEdit ? undefined : 'Your progress'}><Icon name="edit" size={22} /></a
			>
		</div>

		<div class="mt-2 flex gap-4 sm:gap-6">
			<button
				type="button"
				class="flex h-[222px] w-[148px] shrink-0 items-center justify-center self-start overflow-hidden rounded-2xl bg-(--cat-ink)/15 sm:h-72 sm:w-48"
				onclick={oncover}
				aria-label="View cover"
			>
				<Cover src={coverSrc} class="h-full w-full object-cover">
					<ListIcon icon={cat.icon} size={72} />
				</Cover>
			</button>

			<div class="flex min-w-0 flex-1 flex-col">
				<h1
					class="font-display leading-[1.08] font-extrabold tracking-tight [overflow-wrap:anywhere] {titleSize}"
				>
					{item.title}
				</h1>
				{#if item.subtitle}<p class="mt-1.5 text-sm break-words sm:text-base">{item.subtitle}</p>{/if}

				<!-- Not editable: it is the average of the ratings on the viewer's own logs -->
				<div
					class="mt-auto pt-4"
					title="Rating comes from your logs: it is the average of the ratings on them"
				>
					{#if score !== null}
						<p class="font-display text-[74px] leading-none font-extrabold tabular-nums sm:text-[96px]">
							<span aria-hidden="true">{score.toFixed(1)}</span>
							<span class="sr-only">{`${formatPoints(score)} out of 10`}</span>
						</p>
						<p class="mt-1 text-sm">{ratedLogs > 1 ? `Average of ${ratedLogs} logs` : '1 rating'}</p>
					{:else if !shared}
						<p class="text-sm font-medium">No rating yet</p>
					{/if}
					{#if shareHint}
						<p class="mt-1 flex items-start gap-1.5 text-sm">
							<Icon name="users" size={14} class="mt-[3px] shrink-0" />
							<span class="min-w-0 break-words">{shareHint}</span>
						</p>
					{/if}
				</div>
			</div>
		</div>
	</div>
</ColorHeader>
