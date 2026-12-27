<script lang="ts">
	import { formatDate } from '$lib/dates';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import Stamp from '$lib/components/Stamp.svelte';
	import { categoryVars } from '$lib/kinds';
	import { toDisplay } from '$lib/ratings';
	import { setlistSections } from '$lib/setlists';

	let { data } = $props();
	const item = $derived(data.item);
	const base = $derived(`/s/${data.token}`);
	const hero = $derived(item.images[0] ?? null);
	const whose = $derived(`${item.list.owner}'s ${item.list.name}`);
	const score = $derived(toDisplay(item.rating));
	const logCount = $derived(item.logs.length + item.moreLogs);

	let heroBroken = $state(false);

	const plays = $derived(
		item.listening
			? `${item.listening.plays === 1 ? 'Played once' : `Played ${item.listening.plays} times`}${
					item.listening.lastPlayed ? ` · last ${formatDate(item.listening.lastPlayed)}` : ''
				}`
			: ''
	);
	const setlistTitle = (sl: { songs: unknown[]; tour: string | null }) =>
		`${sl.songs.length ? `Setlist · ${sl.songs.length} songs` : 'Setlist'}${sl.tour ? ` · ${sl.tour}` : ''}`;
</script>

<svelte:head><title>{item.title} · {whose} · The Whatever Tracker</title></svelte:head>

<div style={categoryVars(item.list.color)}>
	<section class="cat-fill on-cat">
		<div class="mx-auto max-w-3xl px-4 pt-2 pb-5 sm:pt-6 sm:pb-8">
			<a href={base} class="mb-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-bold">
				<Icon name="chevron-left" size={18} />
				<ListIcon icon={item.list.icon} size={16} />
				{item.list.name}
			</a>
			<div class="flex gap-4 sm:gap-6">
				<div
					class="flex aspect-[2/3] w-32 shrink-0 items-center justify-center self-start overflow-hidden rounded-2xl sm:w-52"
					style="background: color-mix(in srgb, var(--cat-ink) 16%, var(--cat))"
				>
					{#if hero && !heroBroken}
						<a href={hero.full} target="_blank" rel="noopener noreferrer" class="block h-full w-full">
							<img
								src={hero.thumb}
								alt=""
								class="h-full w-full object-cover"
								onerror={() => (heroBroken = true)}
							/>
						</a>
					{:else}
						<ListIcon icon={item.list.icon} size={64} />
					{/if}
				</div>
				<div class="flex min-w-0 flex-1 flex-col gap-2">
					<h1 class="font-display text-3xl leading-tight font-extrabold break-words sm:text-5xl">
						{item.title}
					</h1>
					{#if item.subtitle}<p class="font-medium break-words">{item.subtitle}</p>{/if}
					<p class="text-sm font-medium break-words">{whose}</p>
					<div class="mt-auto space-y-2 pt-2">
						{#if item.statusLabel || item.favorite}
							<div class="flex flex-wrap items-center gap-3">
								{#if item.statusLabel}
									<span class="rounded-[10px] border border-current px-2.5 py-1 text-sm font-bold">
										{item.statusLabel}
									</span>
								{/if}
								{#if item.favorite}
									<span class="inline-flex items-center gap-1 text-sm font-bold">
										<Icon name="heart" size={16} filled /> Favorite
									</span>
								{/if}
							</div>
						{/if}
						{#if score !== null}
							<p
								class="font-display text-6xl leading-none font-extrabold tabular-nums sm:text-7xl"
								title="Rating"
							>
								<span aria-hidden="true">{score.toFixed(1)}</span>
								<span class="sr-only">{`${score} out of 10`}</span>
							</p>
						{/if}
					</div>
				</div>
			</div>
		</div>
	</section>

	<div class="mx-auto max-w-3xl space-y-8 px-4 pt-5">
		{#if item.genres.length || item.tags.length}
			<div class="flex flex-wrap gap-1.5">
				{#each item.genres as g, gi (gi)}<span class="badge">{g}</span>{/each}
				{#each item.tags as t, ti (ti)}<span class="badge">{`#${t}`}</span>{/each}
			</div>
		{/if}

		{#if item.description}
			<p class="text-sm leading-relaxed whitespace-pre-line">{item.description}</p>
		{/if}

		{#if item.fields.length || item.facts.length}
			<section>
				<h2 class="mb-2 font-display text-xl font-extrabold">Details</h2>
				<dl class="divide-y divide-border rounded-[18px] bg-surface text-sm">
					{#each item.fields as f, fi (fi)}
						<div class="flex gap-3 p-3">
							<dt class="w-2/5 shrink-0 text-muted sm:w-1/4">{f.label}</dt>
							<dd class="min-w-0 flex-1 break-words whitespace-pre-line">{f.value}</dd>
						</div>
					{/each}
					{#each item.facts as f, fi (fi)}
						<div class="flex gap-3 p-3">
							<dt class="w-2/5 shrink-0 text-muted sm:w-1/4">{f.label}</dt>
							<dd class="min-w-0 flex-1 break-words">{f.value}</dd>
						</div>
					{/each}
				</dl>
			</section>
		{/if}

		{#if item.images.length > 1}
			<section>
				<h2 class="mb-2 font-display text-xl font-extrabold">Photos</h2>
				<div class="flex flex-wrap gap-2">
					{#each item.images as img, ii (ii)}
						<a
							href={img.full}
							target="_blank"
							rel="noopener noreferrer"
							class="h-24 w-24 overflow-hidden rounded-[10px] bg-surface-2"
						>
							<img src={img.thumb} alt="" loading="lazy" class="h-full w-full object-cover" />
						</a>
					{/each}
				</div>
			</section>
		{/if}

		<section class="rounded-[18px] bg-surface p-4">
			<div class="mb-3 flex items-baseline justify-between gap-3">
				<h2 class="font-display text-xl font-extrabold">Dates logged</h2>
				{#if logCount}
					<p class="text-sm text-muted">{logCount === 1 ? 'Once' : `${logCount} times`}</p>
				{/if}
			</div>
			{#if plays}
				<p class="mb-3 flex items-center gap-2 rounded-[14px] bg-bg p-3 text-sm">
					<Icon name="music" size={14} class="shrink-0" />
					{plays}
				</p>
			{/if}
			{#if item.logs.length === 0}
				{#if !plays}<p class="text-sm text-muted">Nothing logged yet.</p>{/if}
			{:else}
				<ol class="divide-y divide-border border-t border-border">
					{#each item.logs as log, li (log.id)}
						<li class="py-3 last:pb-0">
							<div class="flex items-start gap-3">
								<div class="min-w-0 flex-1">
									<p class="mb-1 text-lg"><Stamp date={log.date} /></p>
									{#if log.episodes}
										<p class="flex items-center gap-1 text-sm">
											<Icon name="check" size={14} class="shrink-0" />
											<span>{log.episodes}</span>
										</p>
									{/if}
									{#if log.location}
										<p class="flex items-center gap-1 text-sm text-muted">
											<Icon name="pin" size={14} class="shrink-0" />
											{log.location}
										</p>
									{/if}
								</div>
								<ScoreBlock value={log.rating} size="sm" />
							</div>
							{#each log.fields as f, fi (fi)}
								<p class="mt-2 text-sm">
									<span class="text-muted">{f.label}:</span>
									<span class="whitespace-pre-line">{f.value}</span>
								</p>
							{/each}
							{#if log.notes}<p class="mt-2 text-sm whitespace-pre-line">{log.notes}</p>{/if}
							{#if log.price !== null}<p class="mt-1 text-xs text-muted">Paid {log.price}</p>{/if}
							{#if log.setlist}
								<!-- The newest show's setlist is open; older ones expand on tap -->
								<details class="mt-3 rounded-[14px] bg-bg p-3 text-sm" open={li === 0}>
									<summary class="cursor-pointer font-medium">
										<Icon name="music" size={14} class="inline" />
										{setlistTitle(log.setlist)}
									</summary>
									{#each setlistSections(log.setlist.songs) as sec, si (si)}
										{#if sec.label}
											<p class="mt-3 text-xs font-bold text-muted">{sec.label}</p>
										{/if}
										<ol class="mt-2 list-decimal space-y-0.5 pl-6" start={sec.songs[0].n}>
											{#each sec.songs as s (s.n)}
												<li>
													{s.name}{#if s.cover}<span class="text-muted">{` (${s.cover} cover)`}</span
														>{/if}{#if s.info}<span class="text-xs text-muted">{` · ${s.info}`}</span>{/if}
												</li>
											{/each}
										</ol>
									{/each}
									{#if log.setlist.url}
										<a
											class="mt-3 inline-block font-bold underline"
											href={log.setlist.url}
											target="_blank"
											rel="noopener noreferrer">View on setlist.fm</a
										>
									{/if}
								</details>
							{/if}
							{#if log.images.length}
								<div class="mt-3 flex flex-wrap gap-2">
									{#each log.images as img, ii (ii)}
										<a
											href={img.full}
											target="_blank"
											rel="noopener noreferrer"
											class="h-20 w-20 overflow-hidden rounded-[10px] bg-surface-2"
										>
											<img src={img.thumb} alt="" loading="lazy" class="h-full w-full object-cover" />
										</a>
									{/each}
								</div>
							{/if}
						</li>
					{/each}
				</ol>
				{#if item.moreLogs > 0}
					<p class="mt-4 text-sm text-muted">
						{`and ${item.moreLogs} older ${item.moreLogs === 1 ? 'entry' : 'entries'}`}
					</p>
				{/if}
			{/if}
		</section>
	</div>
</div>
