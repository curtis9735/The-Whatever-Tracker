<script lang="ts">
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import { isBigGap } from '$lib/compare';
	import { formatPoints } from '$lib/ratings';
	import { clockNow, keepTicking } from '$lib/watching-ui.svelte';
	import {
		personLine,
		sealedSentence,
		selectExtras,
		stillWatching,
		watchedLine,
		watchingNow,
		type Member,
		type Person
	} from './item-page';

	let {
		people,
		gap,
		statuses,
		members,
		tracked,
		serverNow,
		onrate
	}: {
		people: Person[];
		gap: number | null;
		statuses: { key: string; label: string }[];
		members: Member[];
		tracked: boolean;
		serverNow: number;
		/** Opens "Add log", where a rating is given */
		onrate: () => void;
	} = $props();

	const sealedText = $derived(sealedSentence(people));

	// Someone else's live check-in: their countdown ticks along, until it runs out
	const now = $derived(clockNow(serverNow));
	keepTicking(() =>
		members.some((m) => m.watching && m.watching.pausedAt === null && m.watching.endsAt > now)
	);
	const extras = $derived(selectExtras(members, tracked, now));
</script>

<!-- Everyone on the list side by side: each person's rating is the average of their logs -->
<section class="card p-4" aria-label="Comparison">
	<div class="grid grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-x-3 gap-y-4">
		{#each people as p (p.key)}
			<div class="min-w-0">
				<p class="flex items-center gap-1 text-sm font-semibold">
					<span class="min-w-0 break-words">{p.name}</span>
					{#if p.favorite}
						<span class="shrink-0" title="Favorite">
							<Icon name="heart" size={12} filled />
							<span class="sr-only">Favorite</span>
						</span>
					{/if}
				</p>
				<div class="my-1.5 flex h-16 items-center">
					{#if p.sealed}
						<span class="flex h-16 w-20 items-center justify-center rounded-xl bg-surface-2 text-muted">
							<Icon name="lock" size={20} /><span class="sr-only">Sealed</span>
						</span>
					{:else if p.rating !== null}
						<ScoreBlock value={p.rating} size="lg" />
					{:else}
						<span class="flex h-16 w-20 items-center justify-center rounded-xl bg-surface-2 text-muted"
							>—</span
						>
					{/if}
				</div>
				<p class="text-xs break-words text-muted">{personLine(statuses, p)}</p>
			</div>
		{/each}
		{#if gap !== null}
			<div class="min-w-0">
				<p class="text-sm font-semibold text-muted">Gap</p>
				<p
					class="my-1.5 flex h-16 items-center font-display text-2xl font-bold tabular-nums {isBigGap(gap)
						? 'text-warn'
						: ''}"
				>
					{formatPoints(gap)}
				</p>
				<p class="text-xs text-muted">{isBigGap(gap) ? 'Far apart' : 'Close'}</p>
			</div>
		{/if}
	</div>
	{#if sealedText}
		<div class="mt-4 border-t border-border pt-3 text-sm">
			<p class="break-words">{sealedText}</p>
			<div class="mt-2 flex flex-wrap gap-2">
				<button type="button" class="btn btn-sm min-h-11" onclick={onrate}>
					<Icon name="star" size={16} /> Rate it
				</button>
				<form method="POST" action="?/unseal" use:enhance>
					<button class="btn btn-sm min-h-11">Show without rating</button>
				</form>
			</div>
		</div>
	{/if}
	{#if extras.length}
		<ul class="mt-4 space-y-1.5 border-t border-border pt-3 text-sm">
			{#each extras as m (m.userId)}
				<li class="min-w-0 break-words">
					<span class="font-medium">{m.name}</span>
					{#if m.watching && stillWatching(m.watching, now)}
						<p class="flex items-center gap-1 cat-text font-semibold tabular-nums">
							<Icon name={m.watching.pausedAt === null ? 'play' : 'pause'} size={14} class="shrink-0" />
							{watchingNow(m.watching, now)}
						</p>
					{/if}
					{#if tracked && m.episodesWatched > 0}
						<p class="flex items-center gap-1 text-muted">
							<Icon name="check" size={14} class="cat-text shrink-0" />
							{watchedLine(m)}
						</p>
					{/if}
					{#if m.plays}
						<p class="flex items-center gap-1 text-muted">
							<Icon name="music" size={14} class="shrink-0" />
							{`${m.plays.toLocaleString()} ${m.plays === 1 ? 'play' : 'plays'}`}
						</p>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>
