<script lang="ts">
	import { imageSrc } from '$lib/images';
	import { categoryVars } from '$lib/kinds';
	import CheckInButton from '$lib/components/CheckInButton.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import Stamp from '$lib/components/Stamp.svelte';
	import { weekday } from '$lib/journal';
	import { logEpisodeLabel, parseLogEpisodes } from '$lib/episodes';

	let { data } = $props();
	const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

	function img(r: {
		img_kind: 'upload' | 'url_copy' | 'url_link' | null;
		img_path: string | null;
		img_thumb: string | null;
		img_source: string | null;
	}) {
		return r.img_kind
			? imageSrc({ kind: r.img_kind, path: r.img_path, thumbPath: r.img_thumb, sourceUrl: r.img_source })
			: null;
	}

	// The most recently used started item gets the big block at the top, and isn't repeated below it
	const hero = $derived(data.upNext.find((r) => r.ago));
	const upNextRows = $derived(data.upNext.filter((r) => r !== hero));
	/** A movie, or a show whose next episode is known */
	const canCheckIn = $derived(!!hero && (hero.kind === 'movie' || (hero.kind === 'episode' && !!hero.next)));
	// One thing is watched at a time
	const showCheckIn = $derived(canCheckIn && !data.watching.live);

	/**
	 * Where a list's tile sits beside the big block on wide screens: with only a few lists the tiles
	 * grow to fill the two rows next to it, and with many the rest run on underneath.
	 */
	function tileSpan(i: number) {
		const n = data.categories.length;
		// Nine: the last tile fills the row's end (the big block is a column narrower for nine and ten)
		if (hero && n === 9 && i === 8) return 'xl:col-span-2';
		if (!hero || n > 4) return '';
		if (n === 1) return 'xl:col-span-4 xl:row-span-2';
		if (n === 2) return 'xl:col-span-2 xl:row-span-2';
		return n === 3 && i === 2 ? 'xl:col-span-4' : 'xl:col-span-2';
	}

	const narrowHero = $derived(data.categories.length === 9 || data.categories.length === 10);

	/** The muted second line of a logged row: the episode, where, and the notes */
	function logDetail(a: (typeof data.activity)[number]) {
		return [logEpisodeLabel(parseLogEpisodes(a.ep)), a.location, a.notes].filter(Boolean).join(' · ');
	}

	const greeting = (() => {
		const h = new Date().getHours();
		return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
	})();
</script>

<svelte:head><title>Home · The Whatever Tracker</title></svelte:head>

<h1 class="mb-4 font-display text-[1.625rem] leading-tight font-extrabold break-words md:mb-6 md:text-[2rem]">
	{greeting}, {data.user.displayName}
</h1>

{#if data.categories.length === 0}
	<div class="card mb-8 p-6 text-center">
		<p class="mb-4">You have no lists yet.</p>
		<a class="btn btn-primary" href="/categories/new">Create your first list</a>
	</div>
{:else}
	<section class="mb-8">
		<div
			class="grid auto-rows-[minmax(5.75rem,auto)] grid-cols-2 gap-2.5 sm:grid-cols-3 md:gap-3 lg:grid-cols-4 xl:auto-rows-[minmax(7rem,auto)] {hero
				? 'xl:grid-cols-8'
				: ''}"
		>
			{#if hero}
				<div
					class="hero cat-fill relative isolate col-span-full flex min-h-[11.5rem] overflow-hidden rounded-[18px] xl:row-span-2 {narrowHero
						? 'xl:col-span-3'
						: 'xl:col-span-4'}"
					style={categoryVars(hero.category_color)}
				>
					<div
						class="hero-body flex w-[63%] min-w-0 flex-col p-[1.125rem] {narrowHero
							? ''
							: 'xl:w-[57%] xl:p-6'}"
					>
						<h2
							class="font-display leading-[1.1] font-extrabold {hero.title.length > 24
								? `text-[1.375rem] ${narrowHero ? '' : 'xl:text-[1.875rem]'}`
								: `text-[1.75rem] ${narrowHero ? '' : 'xl:text-[2.5rem]'}`}"
						>
							<!-- The whole block opens the item: this link stretches over it -->
							<a
								href="/items/{hero.id}"
								class="line-clamp-3 break-words outline-none after:absolute after:inset-0 after:z-[1] after:rounded-[18px] focus-visible:after:outline-[3px] focus-visible:after:-outline-offset-[6px] focus-visible:after:outline-[var(--cat-ink)] focus-visible:after:outline-solid"
								>{hero.title}</a
							>
						</h2>
						<p class="mt-2 line-clamp-2 text-sm break-words xl:text-base">{hero.line}</p>
						<div class="hero-actions mt-auto flex flex-wrap items-center gap-2 pt-4">
							{#if canCheckIn}
								<!-- Stays in place while something is watched, so its questions aren't lost -->
								{#key hero.id}
									<CheckInButton
										itemId={hero.id}
										pick={hero.next ?? null}
										cls={showCheckIn
											? 'relative z-[2] inline-flex min-h-11 items-center justify-center gap-2 rounded-[14px] bg-white px-5 text-sm font-bold text-[#15171c] transition select-none hover:bg-[#f1f2f4] active:scale-[0.98] disabled:opacity-60'
											: 'hidden'}
									/>
								{/key}
							{/if}
							{#if !showCheckIn}
								<span
									class="inline-flex min-h-11 items-center rounded-[14px] bg-white px-6 text-sm font-bold text-[#15171c]"
									aria-hidden="true">Open</span
								>
							{/if}
						</div>
					</div>
					<div class="hero-cover absolute inset-y-0 right-0 w-[37%] {narrowHero ? '' : 'xl:w-[43%]'}">
						{#if img(hero)}
							<img src={img(hero)} alt="" class="h-full w-full object-cover" />
						{:else}
							<div class="flex h-full items-center justify-center bg-black/10">
								<ListIcon icon={hero.category_icon} size={72} />
							</div>
						{/if}
					</div>
				</div>
			{/if}
			{#each data.categories as c, i (c.id)}
				<a
					href="/c/{c.slug}"
					class="cat-fill flex min-w-0 flex-col justify-between gap-2 rounded-[18px] p-3.5 transition hover:brightness-110 xl:p-3 {tileSpan(
						i
					)}"
					style={categoryVars(c.color)}
					title={c.name}
				>
					<span class="flex items-start justify-between gap-2">
						<ListIcon icon={c.icon} size={26} />
						<span class="font-display text-lg leading-none font-bold tabular-nums">
							{c.itemCount}<span class="sr-only">{c.itemCount === 1 ? ' item' : ' items'}</span>
						</span>
					</span>
					<span class="min-w-0">
						<span
							class="line-clamp-2 font-display text-[1.0625rem] leading-tight font-bold break-words xl:text-[0.9375rem]"
							>{c.name}</span
						>
						{#if c.ownerName}
							<span class="block truncate text-xs">{c.ownerName}'s list</span>
						{/if}
					</span>
				</a>
			{/each}
		</div>
	</section>
{/if}

{#if data.reviewYear}
	<a
		href="/year/{data.reviewYear}"
		class="mb-8 flex items-center gap-3 rounded-[18px] bg-accent p-4 text-accent-fg transition hover:opacity-90"
	>
		<Icon name="sparkles" size={26} class="shrink-0" />
		<span class="min-w-0 flex-1">
			<span class="block font-display text-lg font-bold">Your {data.reviewYear} in review</span>
			<span class="block text-sm">See your year in lists, watching and music.</span>
		</span>
		<Icon name="chevron-right" size={18} class="shrink-0" />
	</a>
{/if}

{#if data.comingUp.length}
	<section class="mb-8">
		<div class="mb-3 flex items-center justify-between gap-3">
			<h2 class="section-title">Coming up this week</h2>
			<a href="/calendar" class="flex items-center gap-1 text-sm text-accent hover:underline">
				<Icon name="calendar" size={14} /> Calendar
			</a>
		</div>
		<div class="scroll-strip flex gap-3 pb-1">
			{#each data.comingUp as e (e.id)}
				<a href="/items/{e.itemId}" class="w-[7.75rem] shrink-0 md:w-[9.125rem]">
					{@render cover(
						e.imageUrl,
						e.categoryIcon,
						e.categoryColor,
						e.date === data.today ? 'Today' : `${WEEKDAY_SHORT[weekday(e.date)]} ${Number(e.date.slice(8))}`
					)}
					<p class="truncate text-sm font-semibold">{e.title}</p>
					<p class="truncate text-[0.8125rem] text-muted">
						{e.label}{e.episodeTitle ? ` · ${e.episodeTitle}` : ''}
					</p>
				</a>
			{/each}
		</div>
	</section>
{/if}

{#if upNextRows.length}
	{@render strip('Up next', upNextRows)}
{/if}
{#if data.favorites.length}
	{@render strip('Favorites', data.favorites)}
{/if}

<section>
	<div class="mb-3 flex items-center justify-between gap-3">
		<h2 class="section-title">Logged lately</h2>
		<a href="/journal" class="flex items-center gap-1 text-sm text-accent hover:underline">
			<Icon name="book" size={14} /> See all in Journal
		</a>
	</div>
	{#if data.activity.length === 0}
		<p class="text-sm text-muted">
			Nothing logged yet. Search for something you've watched, played or tasted and add a log.
		</p>
	{:else}
		<ul class="grid grid-cols-1 rounded-[18px] bg-surface px-3.5 py-1.5 lg:grid-cols-2 lg:gap-x-7 lg:py-2.5">
			{#each data.activity as a (a.log_id)}
				{@const detail = logDetail(a)}
				<li class="min-w-0 border-b border-border last:border-0 lg:border-0">
					<a
						href="/items/{a.item_id}"
						class="-mx-2 flex min-h-[3.75rem] items-center gap-3 rounded-xl px-2 py-2 hover:bg-surface-2"
						style={categoryVars(a.category_color)}
					>
						<span class="min-w-[3.75rem] shrink-0 text-[0.9375rem]">
							<Stamp date={a.date} year={a.date.slice(0, 4) !== data.today.slice(0, 4)} />
						</span>
						<span class="min-w-0 flex-1">
							<span class="block truncate text-[0.9375rem] font-semibold">{a.title}</span>
							<span class="sr-only">{a.category_name}</span>
							{#if detail}
								<span class="block truncate text-[0.8125rem] text-muted">{detail}</span>
							{/if}
						</span>
						<ScoreBlock value={a.log_rating} size="sm" />
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</section>

{#snippet cover(src: string | null, icon: string, color: string, tag?: string)}
	<div
		class="cat-fill relative mb-2 flex aspect-[2/3] items-center justify-center overflow-hidden rounded-2xl"
		style={categoryVars(color)}
	>
		{#if src}
			<img {src} alt="" loading="lazy" class="h-full w-full object-cover" />
		{:else}
			<ListIcon {icon} size={48} />
		{/if}
		{#if tag}
			<span
				class="absolute top-2 left-2 rounded-lg bg-[#15171c] px-2 py-0.5 text-[0.6875rem] font-semibold whitespace-nowrap text-white"
			>
				{tag}
			</span>
		{/if}
	</div>
{/snippet}

{#snippet strip(title: string, rows: ((typeof data.favorites)[number] & { ago?: string; line?: string })[])}
	<section class="mb-8">
		<h2 class="section-title mb-3">{title}</h2>
		<div class="scroll-strip flex gap-3 pb-1">
			{#each rows as r (r.id)}
				<a href="/items/{r.id}" class="w-[7.75rem] shrink-0 md:w-[9.125rem]">
					{@render cover(img(r), r.category_icon, r.category_color, r.ago)}
					<p class="truncate text-sm font-semibold">{r.title}</p>
					<p class="truncate text-[0.8125rem] text-muted">{r.line ?? r.category_name}</p>
				</a>
			{/each}
		</div>
	</section>
{/snippet}

{#if data.categories.length && data.activity.length === 0 && !data.upNext.length}
	<p class="mt-6 flex items-center gap-2 text-sm text-muted">
		<Icon name="sparkles" size={16} /> Tip: press <kbd class="rounded border border-border px-1">/</kbd> to search
		everything at once.
	</p>
{/if}

<style>
	/* The check-in button's question or error gets the whole block, on a plain panel that reads well */
	.hero:has(:global([role='alert'])) .hero-body {
		width: 100%;
	}
	.hero:has(:global([role='alert'])) .hero-cover {
		display: none;
	}
	.hero-actions :global([role='alert']) {
		position: relative;
		z-index: 2;
		background: var(--bg);
		border-color: var(--border);
	}
	.hero-actions :global([role='alert']:not(.error-box)) {
		color: var(--fg);
	}
</style>
