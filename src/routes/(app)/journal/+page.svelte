<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import Cover from '$lib/components/Cover.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import RangePicker from '$lib/components/RangePicker.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import Stamp from '$lib/components/Stamp.svelte';
	import { formatDate } from '$lib/dates';
	import { categoryVars } from '$lib/kinds';

	let { data } = $props();

	// Carried along when the range or a day is picked: the list, and how listening is shown
	const keep = $derived<Record<string, string>>({
		...(data.list ? { list: data.list.slug } : {}),
		...(data.hasListening ? { listening: data.listening } : {})
	});

	/** The current address with some parameters changed (null removes one); "Show more" is reset. */
	function hrefWith(changes: Record<string, string | null>) {
		const sp = new URLSearchParams(page.url.searchParams);
		sp.delete('limit');
		for (const [k, v] of Object.entries(changes)) {
			if (v === null) sp.delete(k);
			else sp.set(k, v);
		}
		const s = sp.toString();
		return s ? `?${s}` : page.url.pathname;
	}

	/** Clicking a day in the heatmap shows just that day */
	const dayHref = (date: string) => `?${new URLSearchParams({ from: date, to: date, ...keep })}`;

	const groups = $derived.by(() => {
		const out: { date: string; entries: typeof data.entries }[] = [];
		for (const e of data.entries) {
			const last = out.at(-1);
			if (last?.date === e.date) last.entries.push(e);
			else out.push({ date: e.date, entries: [e] });
		}
		return out;
	});

	const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
	/** The day, with every album shown (what a listening row opens) */
	const listeningDayHref = (date: string) =>
		`?${new URLSearchParams({ ...keep, from: date, to: date, listening: 'all' })}`;
	const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

	/** The weekday beside a day's stamp; parsed as local noon so no time zone can shift it */
	const weekday = (date: string) =>
		new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long' });

	// Heatmap shades: the stamp red, stronger for busier days; empty days are plain grey
	const SHADE = [0, 35, 55, 78, 100];
	const shade = (level: number) =>
		level ? `color-mix(in srgb, var(--stamp) ${SHADE[level]}%, var(--surface))` : 'var(--surface-2)';
	const monthAt = $derived(new Map(data.heat.months.map((m) => [m.col, m.label])));
	const ROW_LABELS = ['Sun', '', 'Tue', '', 'Thu', '', 'Sat'];

	// Long ranges scroll sideways; start at the most recent weeks
	let heatEl = $state<HTMLDivElement>();
	$effect(() => {
		void data.heat;
		if (heatEl) heatEl.scrollLeft = heatEl.scrollWidth;
	});
</script>

<svelte:head><title>Journal · The Whatever Tracker</title></svelte:head>

<div class="space-y-6">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div>
			<h1 class="text-[1.75rem] leading-tight font-extrabold tracking-tight">Journal</h1>
			<p class="text-sm text-muted">Everything you've logged, day by day.</p>
		</div>
		<a href="/year" class="btn btn-sm"><Icon name="sparkles" size={14} /> Year in review</a>
	</div>

	<div class="flex flex-wrap items-center gap-2">
		<div class="flex-auto sm:flex-none">
			<RangePicker range={data.range} today={data.today} {keep} />
		</div>
		{#if page.data.categories.length >= 2}
			<select
				class="input w-0 min-w-36 flex-1 border-transparent bg-surface font-semibold sm:w-auto sm:flex-none md:h-10 md:min-h-10"
				aria-label="Which lists"
				value={data.list?.slug ?? ''}
				onchange={(e) => goto(hrefWith({ list: (e.currentTarget as HTMLSelectElement).value || null }))}
			>
				<option value="">All lists</option>
				{#each page.data.categories as c (c.id)}
					<option value={c.slug}>{c.icon} {c.name}{c.ownerName ? ` (${c.ownerName}'s)` : ''}</option>
				{/each}
			</select>
		{/if}
	</div>

	<!-- Stats: one flat band of figures, rows on a phone and side by side when there is room -->
	<div class="grid grid-cols-1 gap-3 rounded-[18px] bg-surface p-4 sm:grid-cols-3 sm:gap-6 sm:p-5">
		{@render stat(
			'Logs',
			data.stats.total.toLocaleString(),
			data.stats.total ? `on ${days(data.stats.activeDays)}` : 'Nothing logged in this range'
		)}
		{@render stat(
			'Most active day',
			data.stats.busiestDay?.name ?? '—',
			data.stats.busiestDay ? `${data.stats.busiestDay.percent}% of activity` : ''
		)}
		{@render stat(
			'Current streak',
			days(data.stats.currentStreak),
			`Any date, not just this range · longest here: ${days(data.stats.longestStreak)}`
		)}
	</div>

	<!-- Heatmap -->
	<section class="rounded-[18px] bg-surface p-4 sm:p-5">
		<h2 class="mb-3 font-display text-lg font-bold">Days you logged</h2>
		<div class="overflow-x-auto pb-1" bind:this={heatEl}>
			<div class="inline-flex gap-[3px] text-[10px] leading-none text-muted">
				<div class="mr-1 grid grid-rows-[14px_repeat(7,13px)] gap-[3px]">
					<span></span>
					{#each ROW_LABELS as label, i (i)}<span class="flex items-center">{label}</span>{/each}
				</div>
				{#each data.heat.weeks as week, col (week[0].date)}
					<div class="grid grid-rows-[14px_repeat(7,13px)] gap-[3px]">
						<span class="w-[13px] overflow-visible whitespace-nowrap">{monthAt.get(col) ?? ''}</span>
						{#each week as cell (cell.date)}
							{#if cell.inRange}
								<!-- Empty days stay clickable but out of the keyboard's way -->
								<a
									href={dayHref(cell.date)}
									tabindex={cell.count ? undefined : -1}
									class="block h-[13px] w-[13px] rounded-[3px] outline-offset-1 hover:outline hover:outline-2 hover:outline-accent"
									style="background: {shade(cell.level)}"
									title="{formatDate(cell.date)}: {cell.count} {cell.count === 1 ? 'activity' : 'activities'}"
									aria-label="{formatDate(cell.date)}: {cell.count} {cell.count === 1
										? 'activity'
										: 'activities'}"
								></a>
							{:else}
								<span class="block h-[13px] w-[13px]"></span>
							{/if}
						{/each}
					</div>
				{/each}
			</div>
		</div>
		<div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
			<span>
				{#if data.heat.truncated}Showing the most recent five years.{:else}Click a day to see just that day.{/if}
			</span>
			<span class="flex items-center gap-1">
				Less
				{#each [0, 1, 2, 3, 4] as level (level)}
					<span class="block h-[13px] w-[13px] rounded-[3px]" style="background: {shade(level)}"></span>
				{/each}
				More
			</span>
		</div>
	</section>

	<!-- Feed -->
	{#if !data.entries.length}
		<div class="rounded-[18px] bg-surface p-8 text-center text-sm text-muted">
			<Icon name="book" size={28} class="mx-auto mb-2" />
			Nothing logged {data.range.key === 'custom' ? 'between these dates' : 'in this range'}{data.list
				? ` in ${data.list.name}`
				: ''}. Each time you add a log (a show you saw, a whiskey you tasted, a movie you watched) it appears
			here.
		</div>
	{:else}
		{#each groups as g (g.date)}
			<section>
				<div class="mb-3 flex items-center justify-between gap-3">
					<h2 class="flex min-w-0 flex-wrap items-center gap-x-3">
						<Stamp date={g.date} class="text-2xl" />
						<span class="text-sm text-muted">{weekday(g.date)}</span>
					</h2>
					<span class="text-xs text-muted">{g.entries.length}</span>
				</div>
				<div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
					{#each g.entries as e (e.id)}
						{#if e.kind === 'listening'}
							<a
								href={listeningDayHref(e.date)}
								class="flex items-center gap-3 rounded-[18px] bg-surface p-3 hover:bg-surface-2 sm:col-span-2 lg:col-span-3"
							>
								<div class="flex shrink-0 -space-x-3">
									{#each e.covers as src, i (i)}
										<Cover
											{src}
											loading="lazy"
											class="h-12 w-12 rounded-[10px] border-2 border-surface object-cover"
										>
											{@render noCover()}
										</Cover>
									{:else}
										{@render noCover()}
									{/each}
								</div>
								<div class="min-w-0 flex-1">
									<p class="flex items-start gap-1.5 font-semibold">
										{#if e.covers.length}<Icon name="music" size={16} class="mt-1 shrink-0" />{/if}
										<span class="line-clamp-2 min-w-0">
											{'Listened to ' +
												plural(e.albums, 'album', 'albums') +
												' · ' +
												plural(e.tracks, 'track', 'tracks')}
										</span>
									</p>
									<p class="text-xs text-muted">
										See the {e.albums === 1 ? 'album' : 'albums'}
									</p>
								</div>
								<Icon name="chevron-right" size={16} class="shrink-0 text-muted" />
							</a>
						{:else}
							<a
								href="/items/{e.itemId}"
								class="flex items-start gap-3 rounded-[18px] bg-surface p-3 hover:bg-surface-2"
								style={categoryVars(e.categoryColor)}
							>
								<Cover src={e.imageUrl} loading="lazy" class="h-24 w-16 shrink-0 rounded-[10px] object-cover">
									<span class="cat-fill flex h-24 w-16 shrink-0 items-center justify-center rounded-[10px]">
										<ListIcon icon={e.categoryIcon} size={28} />
									</span>
								</Cover>
								<div class="min-w-0 flex-1 space-y-0.5">
									<p class="line-clamp-2 font-semibold break-words">{e.title}</p>
									<p class="cat-text flex items-center gap-1.5 text-xs font-semibold">
										<span class="cat-fill h-2.5 w-2.5 shrink-0 rounded-[3px]"></span>
										<span class="truncate">{e.categoryName}</span>
									</p>
									{#if e.episode}<p class="truncate text-sm">{e.episode}</p>{/if}
									{#if e.location}
										<p class="flex items-center gap-1 text-xs text-muted">
											<Icon name="pin" size={12} class="shrink-0" />
											<span class="truncate">{e.location}</span>
										</p>
									{/if}
									{#if e.plays}
										<p class="flex items-center gap-1 text-xs text-muted">
											<Icon name="music" size={12} />
											{plural(e.plays, 'track', 'tracks')}
										</p>
									{/if}
									{#if e.setlistSongs}
										<p class="flex items-center gap-1 text-xs text-muted">
											<Icon name="music" size={12} /> Setlist · {e.setlistSongs} songs
										</p>
									{/if}
									{#if e.notes}<p class="line-clamp-2 text-xs break-words text-muted">{e.notes}</p>{/if}
								</div>
								{#if e.rating !== null}<ScoreBlock value={e.rating} size="sm" />{/if}
							</a>
						{/if}
					{/each}
				</div>
			</section>
		{/each}
		{#if data.more}
			<div class="text-center">
				<a class="btn" href={hrefWith({ limit: String(data.limit + 120) })} data-sveltekit-noscroll>
					Show more
				</a>
			</div>
		{/if}
	{/if}
</div>

{#snippet stat(label: string, value: string, sub: string)}
	<div class="grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-x-3 sm:flex sm:flex-col sm:items-start">
		<p class="col-start-2 row-start-1 text-sm font-semibold">{label}</p>
		<p
			class="col-start-1 row-span-2 row-start-1 font-display text-2xl font-extrabold tracking-tight tabular-nums sm:text-3xl"
		>
			{value}
		</p>
		{#if sub}<p class="col-start-2 row-start-2 text-xs text-muted">{sub}</p>{/if}
	</div>
{/snippet}

<!-- A listening day without a cover to show -->
{#snippet noCover()}
	<span class="flex h-12 w-12 items-center justify-center rounded-[10px] bg-surface-2">
		<Icon name="music" size={22} />
	</span>
{/snippet}
