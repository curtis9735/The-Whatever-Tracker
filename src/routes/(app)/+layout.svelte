<script lang="ts">
	import { page } from '$app/state';
	import Icon from '$lib/components/Icon.svelte';
	import SearchOverlay from '$lib/components/SearchOverlay.svelte';
	import OfflineSync from '$lib/components/OfflineSync.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { categoryColor, categoryVars } from '$lib/kinds';
	import WatchCard from '$lib/components/WatchCard.svelte';
	import { searchUi } from '$lib/search-ui.svelte';
	import { watchClock } from '$lib/watching-ui.svelte';

	let { data, children } = $props();

	const path = $derived(page.url.pathname);
	const isActive = (href: string) =>
		href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`);

	// List and item pages wear their list's color, and the top bar joins it
	const pageColor = $derived<string | undefined>(
		path.startsWith('/c/') || /^\/items\/\d+$/.test(path) ? page.data.category?.color : undefined
	);

	const listHasAdd = $derived(page.route.id === '/(app)/c/[slug]' && page.data.category?.access !== 'view');

	// Watching now: the countdowns' clock, and the bar on every page except /watching and the item's
	// own page (which has its own card)
	watchClock(() => data.watching);
	const watchedItemId = $derived(data.watching.live?.itemId ?? data.watching.finished?.itemId);
	const showBar = $derived(
		watchedItemId !== undefined && path !== '/watching' && path !== `/items/${watchedItemId}`
	);
	/** The phone bar's height (0 on desktop, where it's hidden): sticky Save rows sit above it (--watch-bar) */
	let barHeight = $state(0);

	// The phone's offline copy of the lists is made again when this changes (a list or an item was added or removed)
	const listsSignature = $derived(
		`${data.categories.map((c) => c.id).join(',')}:${data.categories.reduce((n, c) => n + c.itemCount, 0)}`
	);

	function onKey(e: KeyboardEvent) {
		const target = e.target as HTMLElement;
		const typing = target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
		if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
			e.preventDefault();
			searchUi.open = true;
		}
	}
</script>

<svelte:window onkeydown={onKey} />

<!-- The phone's status bar matches the top bar on colored pages (this wins over the tags in app.html) -->
<svelte:head>
	{#if pageColor}<meta name="theme-color" content={categoryColor(pageColor)} />{/if}
</svelte:head>

<div class="min-h-dvh md:pl-64" style="--watch-bar: {showBar ? barHeight : 0}px">
	<!-- Desktop sidebar -->
	<aside class="fixed inset-y-0 left-0 z-20 hidden w-64 flex-col bg-bg md:flex">
		<a href="/" class="px-6 pt-6 pb-5 font-display text-[1.35rem] font-extrabold tracking-tight">
			Whatever Tracker
		</a>
		<nav class="flex-1 overflow-y-auto px-3 pb-4" aria-label="Main">
			<a href="/" class="nav-link" class:nav-active={isActive('/')}><Icon name="home" size={18} /> Home</a>
			<a href="/journal" class="nav-link" class:nav-active={isActive('/journal')}
				><Icon name="book" size={18} /> Journal</a
			>
			<a href="/calendar" class="nav-link" class:nav-active={isActive('/calendar')}
				><Icon name="calendar" size={18} /> Calendar</a
			>
			<a href="/year" class="nav-link" class:nav-active={isActive('/year')}
				><Icon name="chart" size={18} /> Year in review</a
			>
			<button class="nav-link w-full" onclick={() => (searchUi.open = true)}>
				<Icon name="search" size={18} /> Search
				<kbd class="ml-auto rounded-md bg-surface px-1.5 text-[10px] text-muted">Ctrl K</kbd>
			</button>
			<a href="/add" class="nav-link" class:nav-active={isActive('/add')}
				><Icon name="plus" size={18} /> Add</a
			>

			<p class="sr-only">Lists</p>
			<div class="h-5"></div>
			<!-- Their own lists, then the ones shared with them (marked, with whose they are on hover) -->
			{#each data.categories as c (c.id)}
				<a
					href="/c/{c.slug}"
					class="nav-link"
					class:nav-active={isActive(`/c/${c.slug}`)}
					style={categoryVars(c.color)}
					title={c.ownerName ? `${c.ownerName}'s list` : undefined}
				>
					<span class="cat-fill -ml-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg">
						<ListIcon icon={c.icon} size={16} />
					</span>
					<span class="flex min-w-0 items-center gap-1.5">
						<span class="truncate">{c.name}</span>
						{#if c.ownerName}
							<Icon name="users" size={12} class="shrink-0 text-muted" />
							<span class="sr-only">{`(${c.ownerName}'s list)`}</span>
						{/if}
					</span>
					<span class="ml-auto text-xs text-muted tabular-nums">{c.itemCount}</span>
				</a>
			{/each}
			<a href="/categories" class="nav-link text-muted" class:nav-active={isActive('/categories')}>
				<Icon name="list" size={18} /> Manage lists
			</a>
		</nav>
		<div class="p-3">
			{#if showBar}
				<div class="mb-2">
					<WatchCard
						live={data.watching.live}
						finished={data.watching.finished}
						serverNow={data.watching.now}
						variant="bar"
					/>
				</div>
			{/if}
			{#if data.user.isAdmin}
				<a href="/admin/users" class="nav-link" class:nav-active={isActive('/admin')}>
					<Icon name="shield" size={18} /> Household
				</a>
			{/if}
			<a href="/settings" class="nav-link" class:nav-active={isActive('/settings')}>
				<Icon name="user" size={18} />
				<span class="truncate">{data.user.displayName}</span>
			</a>
		</div>
	</aside>

	<!-- Top bar -->
	<header
		class="sticky top-0 z-10 pt-[env(safe-area-inset-top)] {pageColor ? 'on-cat cat-fill' : 'bg-bg'}"
		style={pageColor ? categoryVars(pageColor) : undefined}
	>
		<div class="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4 md:px-8">
			<a href="/" class="font-display text-xl font-extrabold tracking-tight md:hidden">Tracker</a>
			<button
				class="-mr-2.5 ml-auto flex h-11 w-11 items-center justify-center rounded-[14px] md:hidden {pageColor
					? 'hover:bg-current/15'
					: 'hover:bg-surface'}"
				onclick={() => (searchUi.open = true)}
				aria-label="Search"
			>
				<Icon name="search" size={22} stroke={2.2} />
			</button>
			<button
				class="hidden min-h-10 max-w-md flex-1 items-center gap-2 rounded-[14px] px-3 text-left text-sm text-muted md:flex {pageColor
					? 'bg-bg'
					: 'bg-surface hover:bg-surface-2'}"
				onclick={() => (searchUi.open = true)}
			>
				<Icon name="search" size={18} />
				<span class="truncate">Search movies, games, whiskey…</span>
				<kbd class="ml-auto rounded-md border border-border px-1.5 text-[10px]">/</kbd>
			</button>
			<!-- A list you can add to has its own Add, straight to that list -->
			{#if !listHasAdd}
				<a href="/add" class="btn btn-primary ml-auto hidden md:inline-flex"
					><Icon name="plus" size={18} /> Add</a
				>
			{/if}
		</div>
	</header>

	<!-- Phones: more room at the bottom while the now-watching bar shows, so nothing hides behind it -->
	<main class="mx-auto max-w-6xl px-4 pt-4 md:px-8 md:pt-6 md:pb-12 {showBar ? 'pb-48' : 'pb-28'}">
		<OfflineSync userId={data.user.id} signature={listsSignature} />
		{@render children()}
	</main>

	<!-- Phones: the now-watching bar, just above the bottom navigation -->
	{#if showBar}
		<div
			class="fixed inset-x-0 z-20 px-2 pb-2 md:hidden"
			style="bottom: calc(4rem + 1px + env(safe-area-inset-bottom))"
			bind:offsetHeight={barHeight}
		>
			<div class="mx-auto max-w-md">
				<WatchCard
					live={data.watching.live}
					finished={data.watching.finished}
					serverNow={data.watching.now}
					variant="bar"
				/>
			</div>
		</div>
	{/if}

	<!-- Mobile bottom navigation -->
	<nav class="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-bg pb-safe md:hidden" aria-label="Main">
		<div class="mx-auto grid max-w-md grid-cols-5">
			<a href="/" class="tab" class:tab-active={isActive('/')}><Icon name="home" /><span>Home</span></a>
			<!-- Search lives in the top bar on phones too -->
			<a href="/journal" class="tab" class:tab-active={isActive('/journal')}>
				<Icon name="book" /><span>Journal</span>
			</a>
			<a href="/add" class="tab" aria-label="Add">
				<span class="flex h-[52px] w-14 items-center justify-center rounded-[18px] bg-accent text-accent-fg">
					<Icon name="plus" size={28} stroke={2.4} />
				</span>
			</a>
			<a href="/categories" class="tab" class:tab-active={isActive('/categories') || path.startsWith('/c/')}>
				<Icon name="grid" /><span>Lists</span>
			</a>
			<a href="/settings" class="tab" class:tab-active={isActive('/settings') || isActive('/admin')}>
				<Icon name="user" /><span>Me</span>
			</a>
		</div>
	</nav>
</div>

<SearchOverlay
	bind:open={searchUi.open}
	categories={data.categories}
	searchKinds={data.searchKinds}
	setlistReady={data.setlistReady}
/>
