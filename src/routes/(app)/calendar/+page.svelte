<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import Icon from '$lib/components/Icon.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { monthLabel, shiftMonth } from '$lib/calendar';
	import { addDays } from '$lib/journal';
	import { formatDate, formatWeekdayDate } from '$lib/dates';
	import { categoryVars } from '$lib/kinds';

	let { data, form } = $props();

	const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
	const MAX_IN_CELL = 3;

	/** This page with some parameters changed (null removes one) */
	function hrefWith(changes: Record<string, string | null>, hash = '') {
		const sp = new URLSearchParams(page.url.searchParams);
		for (const [k, v] of Object.entries(changes)) {
			if (v === null) sp.delete(k);
			else sp.set(k, v);
		}
		const s = sp.toString();
		return `${s ? `?${s}` : page.url.pathname}${hash}`;
	}

	const byDay = $derived.by(() => {
		const map = new Map<string, typeof data.events>();
		for (const e of data.events) map.set(e.date, [...(map.get(e.date) ?? []), e]);
		return map;
	});
	/** Days of this month that have releases, for the list view */
	const listDays = $derived(
		[...byDay.keys()].filter((d) => d >= data.grid.first && d <= data.grid.last).sort()
	);
	const inMonth = (d: string) => d >= data.grid.first && d <= data.grid.last;
	const dayHref = (d: string) => hrefWith({ view: 'list', month: d.slice(0, 7) }, `#day-${d}`);

	function relative(d: string) {
		if (d === data.today) return 'Today';
		if (d === addDays(data.today, 1)) return 'Tomorrow';
		const days = Math.round((Date.parse(d) - Date.parse(data.today)) / 86_400_000);
		return days > 0 ? `In ${days} days` : '';
	}

	function checkedAgo(iso: string | null) {
		if (!iso) return 'Not checked yet';
		const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
		if (min < 1) return 'Checked just now';
		if (min < 60) return `Checked ${min} min ago`;
		const h = Math.round(min / 60);
		if (h < 24) return `Checked ${h} ${h === 1 ? 'hour' : 'hours'} ago`;
		const d = Math.round(h / 24);
		return `Checked ${d} ${d === 1 ? 'day' : 'days'} ago`;
	}

	let fetching = $state(false);
	const linkedTotal = $derived(data.lists.reduce((n, l) => n + l.linked, 0));
</script>

<svelte:head><title>Calendar · The Whatever Tracker</title></svelte:head>

<div class="space-y-5">
	<div>
		<h1 class="text-[1.75rem] leading-tight font-extrabold tracking-tight">Calendar</h1>
		<p class="text-sm text-muted">Upcoming episodes, movies and games from your lists.</p>
	</div>

	{#if !data.ready}
		<div class="rounded-[18px] bg-surface p-5 text-sm">
			<p class="mb-1 font-display text-lg font-bold">Connect a source to see release dates</p>
			<p class="text-muted">
				Air dates come from TMDB (TV shows and movies) and IGDB (video games). Connect them under
				<a class="text-fg underline" href="/settings#integrations">Me → Online lookups</a>.
			</p>
		</div>
	{/if}

	<section class="space-y-4">
		<!-- Toolbar -->
		<div class="flex flex-wrap items-center gap-2">
			<div class="flex items-center rounded-[14px] bg-surface">
				<a
					class="btn btn-ghost btn-icon"
					href={hrefWith({ month: shiftMonth(data.month, -1) })}
					aria-label="Previous month"
				>
					<Icon name="chevron-left" size={18} />
				</a>
				<h2 class="min-w-36 text-center font-display text-lg font-bold">{monthLabel(data.month)}</h2>
				<a
					class="btn btn-ghost btn-icon"
					href={hrefWith({ month: shiftMonth(data.month, 1) })}
					aria-label="Next month"
				>
					<Icon name="chevron-right" size={18} />
				</a>
			</div>
			<a class="btn btn-sm" href={hrefWith({ month: null })}>Today</a>

			<div class="ml-auto flex flex-wrap items-center gap-2">
				<form
					method="POST"
					action="?/refresh"
					use:enhance={() => {
						fetching = true;
						return async ({ update }) => {
							await update({ reset: false });
							fetching = false;
						};
					}}
				>
					<button class="btn btn-sm" disabled={fetching || !data.ready}>
						<Icon name="refresh" size={14} class={fetching ? 'animate-spin' : ''} />
						{fetching ? 'Looking up…' : 'Fetch new releases'}
					</button>
				</form>

				<div class="flex rounded-[14px] bg-surface" role="group" aria-label="View">
					<a
						href={hrefWith({ view: null })}
						class="btn btn-ghost btn-sm {data.view === 'grid' ? 'bg-accent text-accent-fg' : ''}"
						aria-label="Month grid"
						aria-current={data.view === 'grid' ? 'page' : undefined}><Icon name="grid" size={16} /></a
					>
					<a
						href={hrefWith({ view: 'list' })}
						class="btn btn-ghost btn-sm {data.view === 'list' ? 'bg-accent text-accent-fg' : ''}"
						aria-label="List"
						aria-current={data.view === 'list' ? 'page' : undefined}><Icon name="list" size={16} /></a
					>
				</div>

				<a
					class="btn btn-sm"
					href="/calendar/releases.ics"
					download
					aria-label="Download calendar file"
					title="Download the coming year as a calendar file (.ics) for Apple, Google or Outlook Calendar"
				>
					<Icon name="download" size={16} /><span class="hidden sm:inline">Download .ics</span>
				</a>
			</div>
		</div>

		<p class="text-xs text-muted">{checkedAgo(data.checkedAt)}.</p>
		{#if form && 'refreshed' in form && form.refreshed}
			<p class="ok-box" role="status">
				Found {form.refreshed.releases} release dates for {form.refreshed.items}
				{form.refreshed.items === 1 ? 'title' : 'titles'}{form.refreshed.failed
					? `; ${form.refreshed.failed} couldn't be reached and will be tried again`
					: ''}.
			</p>
		{/if}
		{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}

		{#if data.view === 'grid'}
			<!-- Month grid -->
			<div class="grid grid-cols-7 gap-1 sm:gap-1.5">
				{#each WEEKDAY_SHORT as d (d)}
					<div class="pb-1 text-center text-xs font-medium text-muted">{d}</div>
				{/each}
				{#each data.grid.weeks.flat() as d (d)}
					{@const events = byDay.get(d) ?? []}
					{@const today = d === data.today}
					<div
						class="relative min-h-14 min-w-0 rounded-[10px] p-1 sm:min-h-28 sm:p-1.5 {inMonth(d)
							? 'bg-surface'
							: 'text-muted'}"
					>
						<div class="mb-1 flex justify-end">
							<span
								class="flex h-6 min-w-6 items-center justify-center rounded-md px-1 text-xs font-semibold tabular-nums {today
									? 'bg-accent text-accent-fg'
									: ''}">{Number(d.slice(8))}</span
							>
						</div>
						{#if events.length}
							<!-- Phones: a dot per release, tap for the day -->
							<a
								href={dayHref(d)}
								class="flex flex-wrap justify-center gap-0.5 sm:hidden"
								aria-label="{formatDate(d)}: {events.length} releases"
							>
								{#each events.slice(0, 6) as e (e.id)}
									<span class="cat-fill h-2 w-2 rounded-[2px]" style={categoryVars(e.categoryColor)}></span>
								{/each}
							</a>
							<!-- Larger screens: the releases themselves -->
							<ul class="hidden space-y-0.5 sm:block">
								{#each events.slice(0, MAX_IN_CELL) as e (e.id)}
									<li>
										<a
											href="/items/{e.itemId}"
											class="cat-fill flex items-center gap-1 rounded-md px-1 py-0.5 text-xs font-medium hover:brightness-110"
											style={categoryVars(e.categoryColor)}
											title="{e.title} {e.label}{e.episodeTitle ? ` · ${e.episodeTitle}` : ''}"
										>
											<ListIcon icon={e.categoryIcon} size={12} class="shrink-0" />
											<!-- The title gives way first, so "S5 E1" stays readable -->
											<span class="min-w-0 truncate">{e.title}</span>
											{#if e.kind === 'episode'}<span class="shrink-0 font-normal">{e.label}</span>{/if}
										</a>
									</li>
								{/each}
								{#if events.length > MAX_IN_CELL}
									<li>
										<a href={dayHref(d)} class="block px-1 text-xs font-semibold text-fg hover:underline">
											+{events.length - MAX_IN_CELL} more
										</a>
									</li>
								{/if}
							</ul>
						{/if}
					</div>
				{/each}
			</div>
			{#if data.ready && !data.events.some((e) => inMonth(e.date))}
				<p class="text-center text-sm text-muted">
					{data.checkedAt
						? `No releases in ${monthLabel(data.month)}.`
						: 'Press Fetch new releases to look up air dates for the shows, movies and games in your lists.'}
				</p>
			{/if}
		{:else}
			<!-- List view -->
			{#if !listDays.length}
				<p class="py-6 text-center text-sm text-muted">
					{data.checkedAt
						? `No releases in ${monthLabel(data.month)}.`
						: 'Press Fetch new releases to look up air dates for the shows, movies and games in your lists.'}
				</p>
			{:else}
				<div class="space-y-6">
					{#each listDays as d (d)}
						<section id="day-{d}" class="scroll-mt-24">
							<div class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
								<h3 class="font-display text-lg font-bold">
									{formatWeekdayDate(d, { year: 'always' })}
								</h3>
								{#if relative(d)}
									<span class="badge {d === data.today ? 'bg-accent text-accent-fg' : ''}">{relative(d)}</span
									>
								{/if}
							</div>
							<div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
								{#each byDay.get(d) ?? [] as e (e.id)}
									<a
										href="/items/{e.itemId}"
										class="flex gap-3 rounded-[18px] bg-surface p-2.5 hover:bg-surface-2"
										style={categoryVars(e.categoryColor)}
									>
										{#if e.imageUrl}
											<img
												src={e.imageUrl}
												alt=""
												loading="lazy"
												class="h-16 w-11 shrink-0 rounded-[10px] object-cover"
											/>
										{:else}
											<span
												class="cat-fill flex h-16 w-11 shrink-0 items-center justify-center rounded-[10px]"
											>
												<ListIcon icon={e.categoryIcon} size={22} />
											</span>
										{/if}
										<div class="min-w-0 flex-1">
											<p class="truncate font-semibold">{e.title}</p>
											<p class="truncate text-sm">
												{e.label}{#if e.episodeTitle}<span class="text-muted">{' · '}{e.episodeTitle}</span
													>{/if}
											</p>
											<p class="cat-text flex items-center gap-1.5 text-xs font-semibold">
												<span class="cat-fill h-2.5 w-2.5 shrink-0 rounded-[3px]"></span>
												<span class="truncate">{e.categoryName}</span>
											</p>
										</div>
									</a>
								{/each}
							</div>
						</section>
					{/each}
				</div>
			{/if}
		{/if}
	</section>

	<p class="text-xs text-muted">Choose which lists show here in each list's settings.</p>

	{#if data.ready && data.lists.length && !linkedTotal}
		<p class="text-sm text-muted">
			Nothing in your lists is linked to TMDB or IGDB yet. Add shows, movies and games from the search bar, or
			use
			<strong>Find details on…</strong> on an item, and their dates show up here.
		</p>
	{/if}
</div>
