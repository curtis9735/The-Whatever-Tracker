<script lang="ts">
	import { goto } from '$app/navigation';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import ScoreBlock from '$lib/components/ScoreBlock.svelte';
	import Stamp from '$lib/components/Stamp.svelte';
	import { formatDate } from '$lib/dates';
	import { categoryVars } from '$lib/kinds';

	let { data } = $props();

	const r = $derived(data.review);
	const title = $derived(r.headline.soFar ? `${data.year} so far` : `${data.year} in review`);

	const MONTHS = [
		'January',
		'February',
		'March',
		'April',
		'May',
		'June',
		'July',
		'August',
		'September',
		'October',
		'November',
		'December'
	];
	const num = (n: number) => n.toLocaleString();
	/** "1 album" / "3 albums", as one expression so Svelte's tag-edge trimming can't eat the space */
	const count = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
	const monthMax = $derived(Math.max(1, ...r.months));
	const range = (from: string, to: string) =>
		from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`;

	const peak = $derived(r.highlights.busiestMonth);
	// The highest rated log wears its list's color (the highlight itself only names the list)
	const topColor = $derived.by(() => {
		const t = r.highlights.topRated;
		if (!t) return 'slate';
		const list =
			r.lists.find((l) => l.topRated.some((x) => x.itemId === t.itemId)) ??
			r.lists.find((l) => l.name === t.listName && l.icon === t.listIcon);
		return list?.color ?? 'slate';
	});

	// Desktop lays highlights two to a row; with an odd number, the first row takes three, so none is left alone
	const tileKeys = $derived.by(() => {
		const h = r.highlights;
		return (
			[
				'longestStreak',
				'busiestMonth',
				'newPlaces',
				'newArtists',
				'busiestDay',
				'topRated',
				'first',
				'last'
			] as const
		).filter((k) => h[k]);
	});
	const span = (key: (typeof tileKeys)[number]) => {
		if (tileKeys.length === 1) return 'lg:col-span-6';
		return tileKeys.length % 2 && tileKeys.indexOf(key) < 3 ? 'lg:col-span-2' : 'lg:col-span-3';
	};
</script>

<svelte:head><title>{title} · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-3xl space-y-6 lg:max-w-5xl">
	<!-- Year switcher -->
	{#if data.years.length > 1}
		<div class="flex items-center justify-between gap-2">
			<a
				class="btn btn-icon"
				class:pointer-events-none={data.older === null}
				class:opacity-40={data.older === null}
				aria-disabled={data.older === null}
				tabindex={data.older === null ? -1 : undefined}
				href={data.older === null ? undefined : `/year/${data.older}`}
				aria-label="Previous year"
			>
				<Icon name="chevron-left" size={18} />
			</a>
			<select
				class="input min-h-10 w-auto font-display font-bold"
				aria-label="Year"
				value={String(data.year)}
				onchange={(e) => goto(`/year/${(e.currentTarget as HTMLSelectElement).value}`)}
			>
				{#each data.years as y (y)}
					<option value={String(y)}>{y}</option>
				{/each}
			</select>
			<a
				class="btn btn-icon"
				class:pointer-events-none={data.newer === null}
				class:opacity-40={data.newer === null}
				aria-disabled={data.newer === null}
				tabindex={data.newer === null ? -1 : undefined}
				href={data.newer === null ? undefined : `/year/${data.newer}`}
				aria-label="Next year"
			>
				<Icon name="chevron-right" size={18} />
			</a>
		</div>
	{/if}

	{#if data.empty}
		<div class="rounded-[18px] bg-surface px-6 py-10 text-center text-sm text-muted">
			<h1 class="mb-3 font-display text-4xl font-extrabold text-fg">{title}</h1>
			<p class="mx-auto max-w-md">
				Nothing logged in {data.year}{r.headline.soFar ? ' yet' : ''}. Each time you add a log (a show you
				saw, a whiskey you tasted, a movie you watched) it counts toward your year.
			</p>
			<a href="/journal" class="btn btn-primary mt-5">Open the Journal</a>
		</div>
	{:else}
		<!-- The year in numbers -->
		<section class="space-y-2">
			<div class="cat-fill overflow-hidden rounded-[18px] p-5 sm:p-8" style={categoryVars('violet')}>
				<p class="font-display text-lg font-bold">{r.headline.soFar ? 'So far' : 'The year'}</p>
				<h1
					class="font-display text-[clamp(5.5rem,31vw,13rem)] leading-[0.9] font-extrabold tracking-tight tabular-nums"
				>
					{data.year}
				</h1>
				<p class="mt-2 font-semibold">
					{r.headline.soFar ? 'Your year so far, in numbers.' : 'Your year, in numbers.'}
				</p>
			</div>
			<dl class="grid grid-cols-2 gap-2 sm:grid-cols-4">
				{@render figure(num(r.headline.logged), r.headline.logged === 1 ? 'log' : 'logs', 'orange')}
				{@render figure(
					num(r.headline.activeDays),
					r.headline.activeDays === 1 ? 'active day' : 'active days',
					'emerald'
				)}
				{@render figure(num(r.headline.lists), r.headline.lists === 1 ? 'list used' : 'lists used', 'pink')}
				{@render figure(
					num(r.headline.newItems),
					r.headline.newItems === 1 ? 'new item' : 'new items',
					'amber'
				)}
			</dl>

			<!-- Month by month -->
			<div class="cat-fill rounded-[18px] p-4 sm:p-6" style={categoryVars('indigo')}>
				<h2 class="mb-4 font-display text-2xl font-extrabold">Month by month</h2>
				<ol class="flex h-44 items-end gap-1 sm:gap-2" aria-label="Logs in each month of {data.year}">
					{#each r.months as n, i (i)}
						<li
							class="flex h-full min-w-0 flex-1 flex-col items-center gap-1.5"
							aria-label="{MONTHS[i]}: {count(n, 'log', 'logs')}"
						>
							<span class="flex w-full flex-1 flex-col items-center justify-end gap-1">
								<span class="text-[11px] leading-none font-bold tabular-nums" aria-hidden="true"
									>{n || ''}</span
								>
								<span
									class="w-full rounded-t-md"
									style="height: {n ? Math.max(4, Math.round((n / monthMax) * 88)) : 0}%; background: {peak &&
									peak.month === i + 1
										? 'var(--color-amber-300)'
										: 'var(--cat-ink)'}"
								></span>
							</span>
							<span class="text-[11px] leading-none font-semibold" aria-hidden="true"
								>{MONTHS[i].slice(0, 3)}</span
							>
						</li>
					{/each}
				</ol>
			</div>
		</section>

		<!-- Every list -->
		{#if r.lists.length}
			<h2 class="pt-2 font-display text-3xl font-extrabold">Every list</h2>
			<!-- Two columns on desktop. With an odd number, the busiest list takes the full width first. -->
			<div class="lg:columns-2 lg:gap-4">
				{#each r.lists as l, i (l.id)}
					{@const wide = i === 0 && r.lists.length % 2 === 1}
					<!-- Two short rows sit next to each other, so a half-width block isn't mostly empty -->
					{@const most = l.mostLogged[0]?.count > 1 ? l.mostLogged.length : 0}
					{@const paired = !wide && most > 0 && most <= 2 && l.topRated.length <= 2}
					<!-- Four covers in a half-width block need the widest screens -->
					{@const tight = l.topRated.length + most > 2}
					<section
						class="cat-fill mb-6 break-inside-avoid rounded-[18px] p-4 last:mb-0 sm:p-6 lg:mb-4 {wide
							? 'lg:[column-span:all]'
							: ''}"
						style={categoryVars(l.color)}
					>
						<div class="flex items-center gap-3">
							<ListIcon icon={l.icon} size={40} class="shrink-0" />
							<div class="min-w-0 flex-1">
								<h3 class="truncate font-display text-3xl font-extrabold">
									<a href="/c/{l.slug}" class="hover:underline">{l.name}</a>
								</h3>
								<p class="font-semibold">
									{count(l.logs, 'log', 'logs') + ' · ' + count(l.items, 'item', 'items')}
								</p>
							</div>
							<span
								class="shrink-0 font-display text-5xl leading-none font-extrabold tabular-nums sm:text-6xl"
								aria-hidden="true">{num(l.logs)}</span
							>
						</div>
						<div
							class={wide
								? 'lg:grid lg:grid-cols-8 lg:gap-x-3'
								: paired
									? tight
										? 'xl:grid xl:grid-cols-4 xl:gap-x-3'
										: 'lg:grid lg:grid-cols-4 lg:gap-x-3'
									: ''}
						>
							{#if l.topRated.length}
								<div class={paired ? (tight ? 'xl:col-span-2' : 'lg:col-span-2') : 'lg:col-span-3'}>
									<h4 class="mt-6 mb-2 font-display text-lg font-bold">Top rated</h4>
									<div
										class="grid grid-cols-3 gap-3 sm:grid-cols-5 {paired
											? tight
												? 'lg:grid-cols-3 xl:grid-cols-2'
												: 'lg:grid-cols-2'
											: wide
												? 'lg:grid-cols-3'
												: 'lg:grid-cols-3 xl:grid-cols-4'}"
									>
										{#each l.topRated as t (t.itemId)}
											{@render tile(t, l.icon, false)}
										{/each}
									</div>
								</div>
							{/if}
							{#if l.mostLogged[0] && l.mostLogged[0].count > 1}
								<div class={paired ? (tight ? 'xl:col-span-2' : 'lg:col-span-2') : 'lg:col-span-5'}>
									<h4 class="mt-6 mb-2 font-display text-lg font-bold">Most logged</h4>
									<div
										class="grid grid-cols-3 gap-3 sm:grid-cols-5 {paired
											? tight
												? 'lg:grid-cols-3 xl:grid-cols-2'
												: 'lg:grid-cols-2'
											: wide
												? ''
												: 'lg:grid-cols-3 xl:grid-cols-4'}"
									>
										{#each l.mostLogged as t (t.itemId)}
											{@render tile(t, l.icon, true)}
										{/each}
									</div>
								</div>
							{/if}
						</div>
					</section>
				{/each}
			</div>
		{/if}

		<!-- Watching -->
		{#if r.watching}
			{@const w = r.watching}
			<section class="cat-fill rounded-[18px] p-4 sm:p-6" style={categoryVars('sky')}>
				<h2 class="font-display text-3xl font-extrabold">Watching</h2>
				<dl class="mt-4 grid grid-cols-3 gap-3">
					{@render big(num(w.movies), w.movies === 1 ? 'movie' : 'movies')}
					{@render big(num(w.episodes), w.episodes === 1 ? 'episode' : 'episodes')}
					{@render big(`${w.approximate ? '~' : ''}${num(w.hours)}`, w.hours === 1 ? 'hour' : 'hours')}
				</dl>
				<p class="mt-3 text-xs font-medium">
					Hours are approximate{w.approximate ? ': a usual length is assumed where none is known' : ''}.
				</p>
				{#if w.topShow}
					<h3 class="mt-6 mb-2 font-display text-lg font-bold">Most watched show</h3>
					<a
						href="/items/{w.topShow.itemId}"
						class="flex items-center gap-3 rounded-[14px] bg-bg p-3 text-fg hover:bg-surface"
					>
						<div
							class="flex h-24 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[10px] {w
								.topShow.coverUrl
								? 'bg-surface-2'
								: 'cat-fill'}"
						>
							{#if w.topShow.coverUrl}
								<img src={w.topShow.coverUrl} alt="" loading="lazy" class="h-full w-full object-cover" />
							{:else}
								<ListIcon icon="📺" size={28} />
							{/if}
						</div>
						<div class="min-w-0">
							<p class="truncate font-display text-xl font-bold">{w.topShow.title}</p>
							<p class="text-sm text-muted">{count(w.topShow.count, 'episode', 'episodes')}</p>
						</div>
					</a>
				{/if}
				{#if w.topMovies.length}
					<h3 class="mt-6 mb-2 font-display text-lg font-bold">Top movies</h3>
					<div class="grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-7">
						{#each w.topMovies as t (t.itemId)}
							{@render tile(t, '🎬', false)}
						{/each}
					</div>
				{/if}
				{#if w.busiestDay}
					<p
						class="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[14px] bg-bg p-3 text-sm text-fg"
					>
						<span class="font-semibold">Busiest watching day</span>
						<Stamp date={w.busiestDay.date} />
						<span class="text-muted">{count(w.busiestDay.count, 'watch', 'watches')}</span>
					</p>
				{/if}
			</section>
		{/if}

		<!-- Music -->
		{#if r.music}
			{@const m = r.music}
			<section class="cat-fill rounded-[18px] p-4 sm:p-6" style={categoryVars('teal')}>
				<h2 class="font-display text-3xl font-extrabold">Music</h2>
				<dl class="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
					{@render big(num(m.plays), m.plays === 1 ? 'play' : 'plays')}
					{@render big(num(m.tracks), m.tracks === 1 ? 'track' : 'tracks')}
					{@render big(num(m.albums), m.albums === 1 ? 'album' : 'albums')}
					{@render big(num(m.artists), m.artists === 1 ? 'artist' : 'artists')}
				</dl>

				<h3 class="mt-6 mb-2 font-display text-lg font-bold">Top albums</h3>
				<div class="grid grid-cols-3 gap-3 sm:grid-cols-5">
					{#each m.topAlbums as a, i (i)}
						<svelte:element
							this={a.itemId ? 'a' : 'div'}
							href={a.itemId ? `/items/${a.itemId}` : undefined}
							class="block min-w-0"
						>
							<div
								class="relative mb-1.5 flex aspect-square items-center justify-center overflow-hidden rounded-2xl"
								style="background: color-mix(in srgb, var(--cat-ink) 16%, var(--cat))"
							>
								{#if a.coverUrl}
									<img src={a.coverUrl} alt="" loading="lazy" class="h-full w-full object-cover" />
								{:else}
									<ListIcon icon="💿" size={36} />
								{/if}
								<span
									class="absolute top-1.5 left-1.5 min-w-7 rounded-lg bg-white px-1.5 py-0.5 text-center font-display text-sm font-extrabold text-[#15171c]"
								>
									{i + 1}
								</span>
							</div>
							<p class="truncate text-sm font-bold">{a.title}</p>
							<p class="truncate text-xs font-medium">{a.artist}</p>
							<p class="text-xs font-medium">{count(a.plays, 'play', 'plays')}</p>
						</svelte:element>
					{/each}
				</div>

				<div class="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2">
					<div class="min-w-0">
						<h3 class="mb-2 font-display text-lg font-bold">Top artists</h3>
						<ol class="divide-y divide-border rounded-[14px] bg-bg text-fg">
							{#each m.topArtists as a, i (i)}
								<li class="flex items-center gap-3 p-2.5">
									<span class="w-5 text-center font-display font-extrabold tabular-nums">{i + 1}</span>
									<span
										class="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[10px] {a.coverUrl
											? 'bg-surface-2'
											: 'cat-fill'}"
									>
										{#if a.coverUrl}
											<img src={a.coverUrl} alt="" loading="lazy" class="h-full w-full object-cover" />
										{:else}
											<ListIcon icon="🎤" size={20} />
										{/if}
									</span>
									<span class="min-w-0 flex-1">
										<span class="block truncate text-sm font-semibold">{a.artist}</span>
										<span class="block text-xs text-muted">{count(a.plays, 'play', 'plays')}</span>
									</span>
								</li>
							{/each}
						</ol>
					</div>
					{#if m.topTracks.length}
						<div class="min-w-0">
							<h3 class="mb-2 font-display text-lg font-bold">Top tracks</h3>
							<ol class="divide-y divide-border rounded-[14px] bg-bg text-fg">
								{#each m.topTracks as t, i (i)}
									<li class="flex items-center gap-3 p-2.5">
										<span class="w-5 text-center font-display font-extrabold tabular-nums">{i + 1}</span>
										<span
											class="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[10px] {t.coverUrl
												? 'bg-surface-2'
												: 'cat-fill'}"
										>
											{#if t.coverUrl}
												<img src={t.coverUrl} alt="" loading="lazy" class="h-full w-full object-cover" />
											{:else}
												<Icon name="music" size={18} />
											{/if}
										</span>
										<span class="min-w-0 flex-1">
											<span class="block truncate text-sm font-semibold">{t.name}</span>
											<span class="block truncate text-xs text-muted">
												{(t.artist ? t.artist + ' · ' : '') + count(t.plays, 'play', 'plays')}
											</span>
										</span>
									</li>
								{/each}
							</ol>
						</div>
					{/if}
				</div>

				<div class="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
					<div class="rounded-[14px] bg-bg p-3 text-fg">
						<p class="text-sm font-semibold">Biggest listening day</p>
						<p class="my-1 text-2xl"><Stamp date={m.biggestDay.date} /></p>
						<p class="text-sm text-muted">{count(m.biggestDay.plays, 'play', 'plays')}</p>
					</div>
					<div class="rounded-[14px] bg-bg p-3 text-fg">
						<p class="text-sm font-semibold">Most listened month</p>
						<p class="my-1 font-display text-2xl font-extrabold">{MONTHS[m.busiestMonth.month - 1]}</p>
						<p class="text-sm text-muted">{count(m.busiestMonth.plays, 'play', 'plays')}</p>
					</div>
				</div>
			</section>
		{/if}

		<!-- Highlights -->
		{@const h = r.highlights}
		<section>
			<h2 class="mb-3 pt-2 font-display text-3xl font-extrabold">Highlights</h2>
			<div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6">
				<!-- An odd tile out stretches across, so there is no hole in the row -->
				<div class="flex flex-col gap-2 empty:hidden sm:col-span-2 sm:flex-row sm:flex-wrap lg:contents">
					{#if h.longestStreak}
						<div
							class="cat-fill grow basis-2/5 rounded-[18px] p-4 {span('longestStreak')}"
							style={categoryVars('orange')}
						>
							<p class="font-semibold">Longest streak</p>
							<p class="font-display text-4xl font-extrabold">
								{count(h.longestStreak.days, 'day', 'days')}
							</p>
							<p class="text-sm font-medium">{range(h.longestStreak.from, h.longestStreak.to)}</p>
						</div>
					{/if}
					{#if h.busiestMonth}
						<div
							class="cat-fill grow basis-2/5 rounded-[18px] p-4 {span('busiestMonth')}"
							style={categoryVars('rose')}
						>
							<p class="font-semibold">Busiest month</p>
							<p class="font-display text-4xl font-extrabold">{MONTHS[h.busiestMonth.month - 1]}</p>
							<p class="text-sm font-medium">{count(h.busiestMonth.count, 'log', 'logs')}</p>
						</div>
					{/if}
					{#if h.newPlaces}
						<div
							class="cat-fill grow basis-2/5 rounded-[18px] p-4 {span('newPlaces')}"
							style={categoryVars('emerald')}
						>
							<p class="font-semibold">New places</p>
							<p class="font-display text-4xl font-extrabold">{num(h.newPlaces)}</p>
							<p class="text-sm font-medium">never logged anywhere before</p>
						</div>
					{/if}
					{#if h.newArtists}
						<div
							class="cat-fill grow basis-2/5 rounded-[18px] p-4 {span('newArtists')}"
							style={categoryVars('violet')}
						>
							<p class="font-semibold">New artists</p>
							<p class="font-display text-4xl font-extrabold">{num(h.newArtists)}</p>
							<p class="text-sm font-medium">seen or heard for the first time</p>
						</div>
					{/if}
				</div>
				{#if h.busiestDay}
					<div class="rounded-[18px] bg-surface p-4 sm:col-span-2 {span('busiestDay')}">
						<p class="font-semibold">Busiest day</p>
						<p class="my-1 text-3xl"><Stamp date={h.busiestDay.date} /></p>
						<p class="text-sm text-muted">{count(h.busiestDay.count, 'log', 'logs')}</p>
					</div>
				{/if}
				{#if h.topRated}
					<a
						href="/items/{h.topRated.itemId}"
						class="flex items-center gap-4 rounded-[18px] bg-surface p-4 hover:bg-surface-2 sm:col-span-2 {span(
							'topRated'
						)}"
						style={categoryVars(topColor)}
					>
						<div
							class="flex h-32 w-[5.5rem] shrink-0 items-center justify-center overflow-hidden rounded-[10px] {h
								.topRated.coverUrl
								? 'bg-surface-2'
								: 'cat-fill'}"
						>
							{#if h.topRated.coverUrl}
								<img src={h.topRated.coverUrl} alt="" loading="lazy" class="h-full w-full object-cover" />
							{:else}
								<ListIcon icon={h.topRated.listIcon} size={36} />
							{/if}
						</div>
						<div class="min-w-0 flex-1">
							<p class="text-sm font-semibold">Highest rated</p>
							<p class="line-clamp-2 font-display text-2xl font-extrabold break-words">{h.topRated.title}</p>
							<p class="flex items-center gap-1.5 text-sm text-muted">
								<ListIcon icon={h.topRated.listIcon} size={14} class="shrink-0" />
								<span class="truncate">{h.topRated.listName}</span>
							</p>
							<p class="mt-1 text-base"><Stamp date={h.topRated.date} /></p>
						</div>
						<ScoreBlock value={h.topRated.rating} />
					</a>
				{/if}
				{#if h.first}
					{@render logCard('First log', h.first, span('first'))}
				{/if}
				{#if h.last}
					{@render logCard(r.headline.soFar ? 'Latest log' : 'Last log', h.last, span('last'))}
				{/if}
			</div>
		</section>
	{/if}
</div>

{#snippet figure(value: string, label: string, color: string)}
	<div class="cat-fill flex min-w-0 flex-col rounded-[18px] p-4" style={categoryVars(color)}>
		<dt class="order-2 text-sm font-semibold">{label}</dt>
		<dd class="order-1 font-display text-5xl font-extrabold tracking-tight tabular-nums">{value}</dd>
	</div>
{/snippet}

{#snippet big(value: string, label: string)}
	<div class="flex min-w-0 flex-col">
		<dt class="order-2 text-sm font-semibold">{label}</dt>
		<dd class="order-1 font-display text-4xl font-extrabold tracking-tight tabular-nums sm:text-5xl">
			{value}
		</dd>
	</div>
{/snippet}

{#snippet tile(
	t: { itemId: number; title: string; coverUrl: string | null; rating: number | null; count: number },
	icon: string,
	showCount: boolean
)}
	<a href="/items/{t.itemId}" class="block min-w-0">
		<div
			class="relative mb-1.5 flex aspect-[2/3] items-center justify-center overflow-hidden rounded-2xl"
			style="background: color-mix(in srgb, var(--cat-ink) 16%, var(--cat))"
		>
			{#if t.coverUrl}
				<img src={t.coverUrl} alt="" loading="lazy" class="h-full w-full object-cover" />
			{:else}
				<ListIcon {icon} size={40} />
			{/if}
			{#if showCount && t.count > 1}
				<span
					class="absolute top-1.5 right-1.5 rounded-lg bg-black/75 px-1.5 py-0.5 text-xs font-bold text-white"
				>
					{'×' + t.count}
				</span>
			{/if}
			<!-- A white score block, so it stands out on the list's own color -->
			<span class="absolute bottom-1.5 left-1.5 flex" style="--cat: #ffffff; --cat-ink: #15171c">
				<ScoreBlock value={t.rating} size="sm" />
			</span>
		</div>
		<p class="line-clamp-2 text-sm leading-snug font-bold break-words">{t.title}</p>
	</a>
{/snippet}

{#snippet logCard(
	label: string,
	e: { itemId: number; title: string; date: string; listName: string; listIcon: string },
	cls: string
)}
	<a href="/items/{e.itemId}" class="block min-w-0 rounded-[18px] bg-surface p-4 hover:bg-surface-2 {cls}">
		<p class="text-sm font-semibold">{label}</p>
		<p class="truncate font-display text-xl font-bold">{e.title}</p>
		<p class="flex items-center gap-1.5 text-sm text-muted">
			<ListIcon icon={e.listIcon} size={14} class="shrink-0" />
			<span class="truncate">{e.listName}</span>
		</p>
		<p class="mt-2 text-lg"><Stamp date={e.date} /></p>
	</a>
{/snippet}
