<script lang="ts">
	import { goto } from '$app/navigation';
	import { tick } from 'svelte';
	import { backupKind, categoryVars, KIND_BY_KEY, KINDS, lookupKinds, PROVIDER_LABELS } from '$lib/kinds';
	import { newItemFromScan } from '$lib/scan';
	import type { ListAccess, LocalSearchHit, SearchResult, StatusDef } from '$lib/types';
	import AddPanel, { type Target } from './AddPanel.svelte';
	import BarcodeScanner from './BarcodeScanner.svelte';
	import Icon from './Icon.svelte';
	import ListIcon from './ListIcon.svelte';
	import ScoreBlock from './ScoreBlock.svelte';

	interface Cat {
		id: number;
		name: string;
		slug: string;
		icon: string;
		color: string;
		statuses: StatusDef[];
		providerKinds: string[];
		/** The viewer's: owner, edit or view (lists shared to view can't be added to) */
		access?: ListAccess;
		/** Whose list it is, when someone else shared it */
		ownerName?: string | null;
	}

	let {
		open = $bindable(false),
		categories,
		searchKinds,
		setlistReady = false
	}: { open?: boolean; categories: Cat[]; searchKinds: string[]; setlistReady?: boolean } = $props();

	let dialog: HTMLDialogElement;
	let input = $state<HTMLInputElement>();
	let q = $state('');
	let mode = $state<'search' | 'scan' | 'preview'>('search');

	type GroupState = { status: 'loading' | 'done' | 'error'; message?: string };
	let local = $state<{ status: 'idle' | 'loading' | 'done' | 'error'; hits: LocalSearchHit[] }>({
		status: 'idle',
		hits: []
	});
	let external = $state<Record<string, GroupState>>({});
	/** Items a barcode scan matched, when there are several */
	let scanned = $state<LocalSearchHit[]>([]);
	const hits = $derived(scanned.length ? scanned : local.hits);
	let results = $state<SearchResult[]>([]);
	let inLibrary = $state<Record<string, number>>({});
	let controller: AbortController | null = null;

	const providers = $derived([...new Set(searchKinds.map((k) => k.split(':')[0]))]);
	const failed = (kind: string) => external[kind.split(':')[0]]?.status === 'error';
	const groups = $derived(
		KINDS.filter((k) => searchKinds.includes(k.key))
			// One source failing says nothing while the other one for the same thing still answers
			.filter((k) => {
				const backup = backupKind(k.key);
				return !(failed(k.key) && backup && searchKinds.includes(backup) && !failed(backup));
			})
			.map((k) => ({
				...k,
				// A MusicBrainz group below a working last.fm one gets a neutral title
				group: KINDS.some((m) => backupKind(m.key) === k.key && searchKinds.includes(m.key) && !failed(m.key))
					? `More ${k.group.toLowerCase()}`
					: k.group,
				items: results.filter((r) => r.kindKey === k.key),
				state: external[k.provider]
			}))
	);
	const term = $derived(q.trim());
	// Lists new things can go into: the viewer's own, and shared lists they can edit
	const addable = $derived(categories.filter((c) => c.access !== 'view'));
	/** "Whiskey", or "Whiskey (Daniel's)" for someone else's list */
	const listName = (c: Cat) => (c.ownerName ? `${c.name} (${c.ownerName}'s)` : c.name);

	/** The list a library match is in, for its color */
	const colorOf = (h: LocalSearchHit) => categories.find((c) => c.slug === h.categorySlug)?.color;
	/** The list a source's result would most likely go into, for a cover's stand-in */
	const listFor = (kindKey: string) => addable.find((c) => lookupKinds(c.providerKinds).includes(kindKey));

	$effect(() => {
		if (open && !dialog.open) {
			dialog.showModal();
			tick().then(() => {
				if (mode !== 'search') return;
				input?.focus();
				input?.select();
				// The box keeps its text: ask the library again, as items may have been added or deleted since
				if (term.length >= 2 && !scanned.length && controller) searchLibrary(term, controller.signal);
			});
		} else if (!open && dialog.open) dialog.close();
	});

	$effect(() => {
		const t = term;
		const timer = setTimeout(() => run(t), 250);
		return () => clearTimeout(timer);
	});

	function searchLibrary(t: string, signal: AbortSignal) {
		local = { status: 'loading', hits: local.hits };
		fetch(`/api/search/local?q=${encodeURIComponent(t)}`, { signal })
			.then((r) => (r.ok ? r.json() : Promise.reject(r)))
			.then((d) => (local = { status: 'done', hits: d.hits }))
			.catch((e) => {
				if (e?.name !== 'AbortError') local = { status: 'error', hits: [] };
			});
	}

	function run(t: string) {
		controller?.abort();
		if (t.length < 2) {
			local = { status: 'idle', hits: [] };
			external = {};
			results = [];
			return;
		}
		const c = (controller = new AbortController());
		searchLibrary(t, c.signal);

		results = [];
		inLibrary = {};
		const next: Record<string, GroupState> = {};
		for (const p of providers) next[p] = { status: 'loading' };
		external = next;
		for (const p of providers) {
			const kinds = searchKinds.filter((k) => k.startsWith(`${p}:`)).join(',');
			fetch(`/api/search/${p}?q=${encodeURIComponent(t)}&kinds=${encodeURIComponent(kinds)}`, {
				signal: c.signal
			})
				.then(async (r) => {
					const d = await r.json().catch(() => ({}));
					if (!r.ok) throw new Error(d.message || `${PROVIDER_LABELS[p] ?? p} is unavailable`);
					return d;
				})
				.then((d) => {
					if (c.signal.aborted) return;
					results = [...results, ...d.results];
					inLibrary = { ...inLibrary, ...d.inLibrary };
					external[p] = { status: 'done' };
				})
				.catch((e) => {
					if (e?.name === 'AbortError' || c.signal.aborted) return;
					external[p] = { status: 'error', message: e.message };
				});
		}
	}

	function close() {
		open = false;
		mode = 'search';
		picked = null;
		scanned = [];
	}

	function onDialogClose() {
		open = false;
		mode = 'search';
		scanned = [];
		barcodeMessage = '';
	}

	async function go(href: string) {
		close();
		await goto(href);
	}

	// --- The panel for one title -----------------------------------------------------
	let picked = $state<Target | null>(null);

	function libraryId(r: SearchResult) {
		return inLibrary[`${r.provider}:${r.kind}:${r.id}`];
	}

	function openPanel(target: Target) {
		picked = target;
		mode = 'preview';
	}

	function onAdded(r: SearchResult, id: number) {
		inLibrary = { ...inLibrary, [`${r.provider}:${r.kind}:${r.id}`]: id };
	}

	// --- Barcode ---------------------------------------------------------------------
	let barcodeBusy = $state(false);
	let barcodeMessage = $state('');

	async function onBarcode(code: string) {
		barcodeBusy = true;
		barcodeMessage = '';
		scanned = [];
		try {
			const res = await fetch(`/api/barcode/${code}`);
			const d = await res.json();
			if (!res.ok) throw new Error(d.message || 'Lookup failed');
			if (d.library.length === 1) return go(`/items/${d.library[0].id}`);
			if (d.library.length > 1) {
				// Start from an empty box, so nothing from an earlier search shows with the matches
				controller?.abort();
				q = '';
				results = [];
				external = {};
				scanned = d.library;
				mode = 'search';
				return;
			}
			await go(newItemFromScan(code, d.product));
		} catch (e) {
			barcodeMessage = (e as Error).message;
			mode = 'search';
		} finally {
			barcodeBusy = false;
		}
	}

	function onInputKey(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			(dialog.querySelector('[data-result]') as HTMLElement | null)?.focus();
		}
	}

	function onListKey(e: KeyboardEvent) {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		const all = [...dialog.querySelectorAll<HTMLElement>('[data-result]')];
		// From a row's "+" button, the arrows move on from that row
		const active = document.activeElement as HTMLElement;
		const i = all.indexOf(active.closest('li')?.querySelector<HTMLElement>('[data-result]') ?? active);
		if (i < 0) return;
		e.preventDefault();
		if (e.key === 'ArrowUp' && i === 0) input?.focus();
		else all[Math.min(all.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
	}
</script>

<dialog
	bind:this={dialog}
	onclose={onDialogClose}
	onclick={(e) => e.target === dialog && close()}
	class="m-0 h-dvh max-h-none w-full max-w-none bg-bg p-0 text-fg backdrop:bg-black/50 backdrop:backdrop-blur-sm md:mx-auto md:mt-[8vh] md:h-auto md:max-h-[80vh] md:max-w-2xl md:rounded-[18px] md:border md:border-border md:shadow-2xl"
	aria-label="Search"
>
	<div class="flex h-full flex-col md:max-h-[80vh]">
		<!-- Search bar -->
		<div class="flex items-center gap-1 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-1">
			<div
				class="flex min-w-0 flex-1 items-center gap-2 rounded-2xl bg-surface pr-2 focus-within:ring-2 focus-within:ring-accent focus-within:ring-inset"
			>
				{#if mode !== 'search'}
					<button
						class="btn btn-ghost btn-icon"
						onclick={() => (mode = 'search')}
						aria-label="Back to results"
					>
						<Icon name="chevron-left" />
					</button>
				{:else}
					<Icon name="search" class="ml-3 shrink-0 text-muted" />
				{/if}
				<input
					bind:this={input}
					bind:value={q}
					onkeydown={onInputKey}
					oninput={() => {
						mode = 'search';
						scanned = [];
						barcodeMessage = '';
					}}
					class="min-h-12 w-full min-w-0 bg-transparent px-1 text-lg outline-none placeholder:text-muted"
					placeholder="Search everything…"
					autocomplete="off"
					autocapitalize="off"
					spellcheck="false"
					enterkeyhint="search"
					type="search"
					aria-label="Search everything"
				/>
			</div>
			<button
				class="btn btn-ghost btn-icon"
				onclick={() => (mode = mode === 'scan' ? 'search' : 'scan')}
				aria-label="Scan a barcode"
				title="Scan a barcode"
			>
				<Icon name="barcode" />
			</button>
			<button class="btn btn-ghost btn-icon" onclick={close} aria-label="Close search">
				<Icon name="x" />
			</button>
		</div>

		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div class="flex-1 overflow-y-auto overscroll-contain px-3 py-3 pb-safe" onkeydown={onListKey}>
			{#if mode === 'scan'}
				{#if barcodeBusy}
					<p class="py-10 text-center text-sm text-muted">Looking it up…</p>
				{:else}
					<BarcodeScanner onresult={onBarcode} oncancel={() => (mode = 'search')} />
				{/if}
			{:else if mode === 'preview' && picked}
				{#key picked}
					<AddPanel target={picked} categories={addable} {setlistReady} onadded={onAdded} onclose={close} />
				{/key}
			{:else}
				{#if barcodeMessage}<p class="error-box mb-3" role="alert">{barcodeMessage}</p>{/if}
				{#if term.length < 2 && !scanned.length}
					<div class="px-1 py-6 text-sm text-muted">
						<p class="mb-4">
							Type to search your library{searchKinds.length ? ' and every connected source at once' : ''}.
						</p>
						{#if addable.length}
							<p class="text-sm font-bold text-muted mb-2">Add something new</p>
							<div class="flex flex-wrap gap-2">
								{#each addable as c (c.id)}
									<button class="chip gap-2 pl-1.5" onclick={() => go(`/items/new?category=${c.slug}`)}>
										{@render swatch(c)}{listName(c)}
									</button>
								{/each}
							</div>
						{/if}
					</div>
				{:else}
					<!-- Library -->
					<section class="mb-5">
						<h2 class="text-sm font-bold text-muted mb-2 px-1">In your library</h2>
						{#if local.status === 'loading' && !hits.length}
							{@render skeleton()}
						{:else if hits.length === 0}
							<p class="px-1 text-sm text-muted">Nothing yet.</p>
						{:else}
							<ul class="space-y-1">
								{#each hits as h (h.id)}
									<li class="flex items-center gap-1">
										<a
											href="/items/{h.id}"
											data-result
											onclick={(e) => {
												e.preventDefault();
												go(`/items/${h.id}`);
											}}
											class="flex min-w-0 flex-1 items-center gap-3 rounded-[14px] p-2 hover:bg-surface focus:bg-surface focus:ring-2 focus:ring-accent focus:outline-none focus:ring-inset"
											style={categoryVars(colorOf(h) ?? '')}
										>
											{@render thumb(h.imageUrl, h.categoryIcon, colorOf(h))}
											<div class="min-w-0 flex-1">
												<p class="truncate font-medium">{h.title}</p>
												<p class="truncate text-xs text-muted">
													<ListIcon icon={h.categoryIcon} size={12} class="inline-block align-[-2px]" />
													{h.categoryName}{h.subtitle ? ` · ${h.subtitle}` : ''}{h.status
														? ` · ${h.status}`
														: ''}
												</p>
											</div>
											<ScoreBlock value={h.rating} size="sm" />
										</a>
										{@render quickAdd(h.id, h.title)}
									</li>
								{/each}
							</ul>
						{/if}
					</section>

					<!-- External groups -->
					{#each groups as g (g.key)}
						{#if g.state?.status === 'loading' || g.items.length || g.state?.status === 'error'}
							<section class="mb-5">
								<h2 class="text-sm font-bold text-muted mb-2 flex items-center gap-2 px-1">
									{g.group}
									<span class="font-sans text-sm font-normal text-muted">· {PROVIDER_LABELS[g.provider]}</span
									>
								</h2>
								{#if g.state?.status === 'loading' && !g.items.length}
									{@render skeleton()}
								{:else if g.state?.status === 'error'}
									<p class="px-1 text-sm text-muted">{g.state.message}</p>
								{:else}
									<ul class="space-y-1">
										{#each g.items as r (r.kindKey + r.id)}
											<li class="flex items-center gap-1">
												<button
													data-result
													onclick={() => {
														const id = libraryId(r);
														if (id) go(`/items/${id}`);
														else openPanel({ result: r });
													}}
													class="flex min-w-0 flex-1 items-center gap-3 rounded-[14px] p-2 text-left hover:bg-surface focus:bg-surface focus:ring-2 focus:ring-accent focus:outline-none focus:ring-inset"
												>
													{@render thumb(
														r.imageUrl ?? null,
														listFor(r.kindKey)?.icon ?? KIND_BY_KEY.get(r.kindKey)?.icon ?? g.icon,
														listFor(r.kindKey)?.color
													)}
													<div class="min-w-0 flex-1">
														<p class="truncate font-medium">{r.title}</p>
														{#if r.subtitle}<p class="truncate text-xs text-muted">{r.subtitle}</p>{/if}
													</div>
													{#if libraryId(r)}
														<span class="badge">In library</span>
													{:else}
														<Icon name="plus" size={18} class="text-muted" />
													{/if}
												</button>
												{#if libraryId(r)}{@render quickAdd(libraryId(r), r.title)}{/if}
											</li>
										{/each}
									</ul>
								{/if}
							</section>
						{/if}
					{/each}

					<!-- Manual create -->
					{#if addable.length && term.length >= 2}
						<section class="mb-2 rounded-[18px] bg-surface p-3">
							<p class="mb-2 text-sm">
								Create <strong>“{term}”</strong> in…
							</p>
							<div class="flex flex-wrap gap-2">
								{#each addable as c (c.id)}
									<button
										class="chip gap-2 pl-1.5 focus:ring-2 focus:ring-accent focus:outline-none"
										data-result
										onclick={() => go(`/items/new?category=${c.slug}&title=${encodeURIComponent(term)}`)}
									>
										{@render swatch(c)}{listName(c)}
									</button>
								{/each}
							</div>
						</section>
					{/if}
				{/if}
			{/if}
		</div>
	</div>
</dialog>

{#snippet swatch(c: Cat)}
	<span class="cat-fill flex h-6 w-6 items-center justify-center rounded-lg" style={categoryVars(c.color)}>
		<ListIcon icon={c.icon} size={14} />
	</span>
{/snippet}

<!-- Without a cover (or with one that fails to load), a block in the list's color with its icon -->
{#snippet thumb(url: string | null, icon: string, color: string | undefined)}
	<div
		class="relative flex h-14 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[10px] {color
			? 'cat-fill'
			: 'bg-surface-2 text-muted'}"
		style={color ? categoryVars(color) : undefined}
	>
		<ListIcon {icon} size={20} />
		{#if url}
			<img
				src={url}
				alt=""
				loading="lazy"
				class="absolute inset-0 h-full w-full object-cover"
				onerror={(e) => ((e.currentTarget as HTMLImageElement).style.display = 'none')}
			/>
		{/if}
	</div>
{/snippet}

{#snippet skeleton()}
	<div class="space-y-2" aria-hidden="true">
		{#each [1, 2] as i (i)}
			<div class="flex animate-pulse items-center gap-3 p-2">
				<div class="h-14 w-10 rounded-[10px] bg-surface-2"></div>
				<div class="flex-1 space-y-2">
					<div class="h-3 w-2/3 rounded bg-surface-2"></div>
					<div class="h-3 w-1/3 rounded bg-surface-2"></div>
				</div>
			</div>
		{/each}
	</div>
{/snippet}

<!-- Beside a row that opens a page: check in or log without going there -->
{#snippet quickAdd(id: number, title: string)}
	<button
		type="button"
		class="btn btn-ghost btn-icon min-h-11 w-11 shrink-0"
		aria-label="Check in or log {title}"
		title="Check in or log"
		onclick={() => openPanel({ itemId: id, title })}
	>
		<Icon name="plus" size={18} />
	</button>
{/snippet}
