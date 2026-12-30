<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import { lookupKinds, PROVIDER_LABELS, SETLIST_SOURCE } from '$lib/kinds';
	import { newEntryId } from '$lib/offline/helpers';
	import { isFinished } from '$lib/status';
	import type { WatchConflictInfo } from '$lib/watching-ui.svelte';
	import type { ListAccess, NormalizedMetadata, SearchResult, StatusDef } from '$lib/types';
	import CheckinConflict from './CheckinConflict.svelte';
	import EpisodeSelect from './EpisodeSelect.svelte';
	import Icon from './Icon.svelte';
	import RatingInput from './RatingInput.svelte';

	// What can be done with one title picked in search: check in, log it, or (when it's new) just add
	// it. The overlay makes a fresh one for every title, so a late answer can't fill in another's.

	interface Cat {
		id: number;
		name: string;
		icon: string;
		statuses: StatusDef[];
		providerKinds: string[];
		access?: ListAccess;
		ownerName?: string | null;
	}
	type Season = { number: number; aired: number; episodeCount: number };
	type Action = 'checkin' | 'log' | 'add';
	/** A search result not in any list yet, or something already in one */
	export type Target = { result: SearchResult } | { itemId: number; title: string };

	let {
		target,
		categories,
		setlistReady = false,
		onadded,
		onclose
	}: {
		target: Target;
		/** The lists new things can go into */
		categories: Cat[];
		setlistReady?: boolean;
		/** A search result is in the library now */
		onadded: (result: SearchResult, itemId: number) => void;
		onclose: () => void;
	} = $props();

	// The target never changes: another title gets another panel
	const r = untrack(() => ('result' in target ? target.result : null));
	const itemId = untrack(() => ('itemId' in target ? target.itemId : null));
	const givenTitle = untrack(() => ('result' in target ? target.result.title : target.title));

	let heading = $state<HTMLElement>();
	/** False once the panel is gone (Back, another search, closed) */
	let alive = true;

	// --- What it is --------------------------------------------------------------------------
	let details = $state<NormalizedMetadata | null>(null);
	let item = $state<{
		title: string;
		subtitle: string | null;
		imageUrl: string | null;
		watch: 'movie' | 'episode' | null;
		tmdbId: string | null;
		tracked: boolean;
		seasons: Season[];
		next: { season: number; episode: number } | null;
	} | null>(null);
	let loadError = $state('');

	const title = $derived(details?.title ?? item?.title ?? givenTitle);
	const subtitle = $derived(details?.subtitle ?? item?.subtitle ?? r?.subtitle);
	const image = $derived(details?.imageUrl ?? item?.imageUrl ?? r?.imageUrl);

	// --- Which list, and what to do ----------------------------------------------------------
	const takes = (c: Cat) => !!r && lookupKinds(c.providerKinds).includes(r.kindKey);
	const sorted = $derived([...categories].sort((a, b) => Number(takes(b)) - Number(takes(a))));
	let categoryId = $state<number | null>(
		untrack(() => (categories.find(takes) ?? categories[0])?.id ?? null)
	);
	const category = $derived(categories.find((c) => c.id === categoryId) ?? null);
	let status = $state(untrack(() => category?.statuses[0]?.key ?? ''));

	const isShow = $derived(r ? r.provider === 'tmdb' && r.kind === 'tv' : !!item?.tracked);
	const canCheckin = $derived(
		r
			? r.provider === 'tmdb' && (r.kind === 'movie' || r.kind === 'tv') && !!category && takes(category)
			: !!item?.watch
	);
	const actions = $derived<{ key: Action; label: string }[]>([
		...(canCheckin ? [{ key: 'checkin' as const, label: 'Check in' }] : []),
		{ key: 'log', label: 'Log it' },
		...(r ? [{ key: 'add' as const, label: 'Just add' }] : [])
	]);
	/** What they tapped; until then, checking in where it can be */
	let chosen = $state<Action>('checkin');
	const action = $derived<Action>(chosen === 'checkin' && !canCheckin ? 'log' : chosen);

	// Lists with setlist.fm turned on get the show from that day attached to the first log
	const showFlow = $derived(setlistReady && !!category?.providerKinds.includes(SETLIST_SOURCE));
	// A finished status (Completed, Seen…) records when as the first log; others add no log
	const finishedAdd = $derived(!!category && isFinished(category.statuses, status));

	// --- What they type ----------------------------------------------------------------------
	function today() {
		const d = new Date();
		return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	}
	let logDate = $state(today());
	let addDate = $state(today());
	let notes = $state('');
	/** Sent with the log, so a second try can't save it twice */
	const entryId = newEntryId();

	// --- Episodes ----------------------------------------------------------------------------
	let seasons = $state<Season[] | null>(null);
	let season = $state<number | null>(null);
	let episode = $state<number | null>(null);

	let start = { season: null as number | null, episode: null as number | null };

	function startAt(list: Season[], next: { season: number; episode: number } | null) {
		const first = (list.find((s) => s.number > 0 && s.episodeCount > 0) ?? list[0])?.number ?? null;
		// Without a season list the numbers are typed, so there is nothing to start from
		start = next ?? { season: first, episode: first === null ? null : 1 };
		({ season, episode } = start);
		seasons = list;
	}

	function choose(key: Action) {
		chosen = key;
		// A check-in needs an episode: "No particular episode" was only for the log
		if (key === 'checkin' && season === null) ({ season, episode } = start);
		clearMessages();
	}

	async function getJson(url: string) {
		const res = await fetch(url);
		const d = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(d.message || 'Could not load details');
		return d;
	}

	async function load() {
		try {
			if (r) {
				if (r.provider === 'tmdb' && r.kind === 'tv') {
					// Without TMDB's season list the numbers are typed instead
					getJson(`/api/tv/${encodeURIComponent(r.id)}`).then(
						(d) => startAt(d.seasons, null),
						() => startAt([], null)
					);
				}
				details = (await getJson(`/api/details/${r.provider}/${r.kind}/${encodeURIComponent(r.id)}`)).details;
			} else {
				const d = await getJson(`/api/quick/item/${itemId}`);
				if (d.tracked) startAt(d.seasons, d.next);
				item = d;
			}
		} catch (e) {
			loadError = navigator.onLine ? (e as Error).message : OFFLINE;
		}
	}

	onMount(() => {
		heading?.focus();
		void load();
		return () => (alive = false);
	});

	// --- Saving ------------------------------------------------------------------------------
	const OFFLINE = "You're offline. Try again when you're back online.";
	let busy = $state(false);
	let problem = $state('');
	let conflict = $state<WatchConflictInfo | null>(null);
	let form = $state<HTMLFormElement>();

	function clearMessages() {
		problem = '';
		conflict = null;
	}

	const reference = () =>
		r ? { provider: r.provider, kind: r.kind, id: r.id, categoryId } : { itemId: itemId! };

	/** The episode picked, or null when none is (number boxes can be left empty) */
	function pick() {
		return isShow && typeof season === 'number' && typeof episode === 'number' ? { season, episode } : null;
	}

	async function post(url: string, body: unknown) {
		if (!navigator.onLine) throw new Error(OFFLINE);
		let res: Response;
		try {
			res = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body)
			});
		} catch {
			throw new Error(navigator.onLine ? "Couldn't reach the server. Try again." : OFFLINE);
		}
		const d = await res.json().catch(() => ({}));
		if (res.status === 409 && d.conflict) return { conflict: d.conflict as WatchConflictInfo };
		if (!res.ok) throw new Error(d.message || 'That didn’t work. Try again.');
		return d;
	}

	/** Runs one save: taps while it is under way are ignored, and what was typed stays if it fails */
	async function save(work: () => Promise<void>) {
		if (busy) return;
		busy = true;
		clearMessages();
		try {
			await work();
		} catch (e) {
			problem = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	/** Saved: go where it leads, unless they've moved on to something else meanwhile */
	async function finish(id: number, href: string | null) {
		if (r) onadded(r, id);
		if (!alive) return invalidateAll();
		onclose();
		if (href) await goto(href, { invalidateAll: true });
		else await invalidateAll();
	}

	function checkIn(replace?: 'finish' | 'cancel') {
		return save(async () => {
			const at = pick();
			if (isShow && !at) throw new Error('Pick a season and episode.');
			const d = await post('/api/quick/checkin', { ...reference(), ...at, replace });
			if (d.conflict) conflict = d.conflict;
			else await finish(d.id, null);
		});
	}

	const ratingTyped = () => {
		const v = form ? new FormData(form).get('rating') : null;
		return v === null || v === '' ? null : Number(v);
	};

	function saveLog() {
		return save(async () => {
			if (!logDate) throw new Error('Pick a date.');
			// Half an episode typed in is a mistake, not "no particular episode"
			if (isShow && !pick() && (season ?? episode) !== null) throw new Error('Pick a season and episode.');
			const d = await post('/api/quick/log', {
				...reference(),
				...pick(),
				entryId,
				date: logDate,
				rating: ratingTyped(),
				notes
			});
			await finish(d.id, d.next);
		});
	}

	function add() {
		return save(async () => {
			const d = await post('/api/items/from-provider', {
				...reference(),
				status: status || null,
				rating: ratingTyped(),
				logDate: finishedAdd && addDate ? addDate : null
			});
			await finish(d.id, d.next ?? `/items/${d.id}`);
		});
	}

	function onSubmit(e: SubmitEvent) {
		e.preventDefault();
		if (action === 'checkin') checkIn();
		else if (action === 'log') saveLog();
		else add();
	}

	const primary = $derived(
		action === 'checkin'
			? busy
				? 'Checking in…'
				: 'Check in'
			: action === 'log'
				? busy
					? 'Saving…'
					: 'Save log'
				: busy
					? 'Adding…'
					: `Add to ${category?.name ?? 'library'}`
	);
	// A show's save waits for its episodes, so a quick tap can't log it without one
	const waiting = $derived(isShow && !seasons && action !== 'add');
	const listName = (c: Cat) => (c.ownerName ? `${c.name} (${c.ownerName}'s)` : c.name);
</script>

<div class="space-y-4">
	<div class="flex gap-4">
		<div class="h-36 w-24 shrink-0 overflow-hidden rounded-2xl bg-surface-2">
			{#if image}<img src={image} alt="" class="h-full w-full object-cover" />{/if}
		</div>
		<div class="min-w-0">
			{#if r}<p class="text-xs text-muted">{PROVIDER_LABELS[r.provider]}</p>{/if}
			<h2
				bind:this={heading}
				tabindex="-1"
				class="font-display text-xl leading-tight font-bold break-words outline-none"
			>
				{title}
			</h2>
			{#if subtitle}<p class="mt-1 text-sm text-muted">{subtitle}</p>{/if}
			{#if details?.genres?.length}
				<div class="mt-2 flex flex-wrap gap-1">
					{#each details.genres.slice(0, 4) as g (g)}<span class="badge">{g}</span>{/each}
				</div>
			{/if}
		</div>
	</div>
	{#if loadError}
		<p class="error-box" role="alert">{loadError}</p>
	{:else if r ? !details : !item}
		<p class="text-sm text-muted" role="status">Loading details…</p>
	{:else if details}
		{#if details.description}<p class="line-clamp-5 text-sm whitespace-pre-line">
				{details.description}
			</p>{/if}
		{#if details.facts.length}
			<dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
				{#each details.facts.slice(0, 5) as f (f.label)}
					<dt class="text-muted">{f.label}</dt>
					<dd class="truncate">{f.value}</dd>
				{/each}
			</dl>
		{/if}
	{/if}

	{#if r || item}
		<div class="card p-4">
			{#if r && !categories.length}
				<p class="text-sm">Create a category first, then you can add this.</p>
			{:else}
				<form bind:this={form} class="space-y-3" onsubmit={onSubmit} novalidate>
					{#if actions.length > 1}
						<fieldset disabled={busy}>
							<legend class="sr-only">What to do with {title}</legend>
							<div class="grid auto-cols-fr grid-flow-col gap-1 rounded-2xl bg-bg p-1">
								{#each actions as a (a.key)}
									<label
										class="flex min-h-11 cursor-pointer items-center justify-center rounded-xl px-1 text-center text-sm font-semibold has-[:checked]:bg-accent has-[:checked]:text-accent-fg has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent"
									>
										<input
											type="radio"
											name="quick-action"
											value={a.key}
											class="sr-only"
											checked={action === a.key}
											onchange={() => choose(a.key)}
										/>
										{a.label}
									</label>
								{/each}
							</div>
						</fieldset>
					{/if}

					{#if r}
						<div>
							<label class="label" for="add-cat">Add to</label>
							<select
								class="input"
								id="add-cat"
								bind:value={categoryId}
								onchange={() => {
									status = category?.statuses[0]?.key ?? '';
									clearMessages();
								}}
							>
								{#each sorted as c (c.id)}
									<option value={c.id}>{c.icon} {listName(c)}</option>
								{/each}
							</select>
						</div>
					{/if}

					{#if isShow && action !== 'add'}
						{#if seasons}
							<EpisodeSelect
								{seasons}
								episodesUrl={(s) =>
									r
										? `/api/tv/${encodeURIComponent(r.id)}?season=${s}`
										: `/items/${itemId}/episodes?season=${s}`}
								bind:season
								bind:episode
								noneLabel={action === 'log' ? 'No particular episode' : null}
								id="quick-episode"
							/>
						{:else}
							<p class="text-sm text-muted" role="status">Loading episodes…</p>
						{/if}
					{/if}

					{#if action === 'add' && category}
						<div>
							<label class="label" for="add-status">Status</label>
							<select class="input" id="add-status" bind:value={status}>
								{#each category.statuses as s (s.key)}<option value={s.key}>{s.label}</option>{/each}
							</select>
						</div>
						{#if finishedAdd}
							<!-- Finished status: it already happened, so record when as the first log -->
							<div>
								<label class="label" for="add-when">When</label>
								<input class="input" id="add-when" type="date" bind:value={addDate} />
								<p class="hint">
									{showFlow
										? "The show's venue and setlist are pulled from setlist.fm for that day."
										: 'Saved as the first entry in its history. Clear the date to skip.'}
								</p>
							</div>
						{/if}
					{:else if action === 'log'}
						<div>
							<label class="label" for="quick-date">Date</label>
							<input class="input" id="quick-date" type="date" bind:value={logDate} />
							{#if r && showFlow}
								<p class="hint">The show's venue and setlist are pulled from setlist.fm for that day.</p>
							{/if}
						</div>
					{/if}

					{#if action !== 'checkin'}
						<div>
							{#key categoryId}
								<RatingInput name="rating" id="add-rating" />
							{/key}
							{#if action === 'add'}
								<p class="hint">Saved on a first log: dated above, or today. Your status stays as chosen.</p>
							{/if}
						</div>
					{/if}
					{#if action === 'log'}
						<div>
							<label class="label" for="quick-notes">Notes</label>
							<textarea class="input" id="quick-notes" maxlength="20000" bind:value={notes}></textarea>
						</div>
					{/if}

					{#if problem}<p class="error-box" role="alert">{problem}</p>{/if}
					{#if conflict && action === 'checkin'}
						<CheckinConflict {conflict} onclose={() => (conflict = null)}>
							<button
								type="button"
								class="btn btn-primary btn-sm"
								disabled={busy}
								onclick={() => checkIn('finish')}>Mark it watched and check in</button
							>
							<button type="button" class="btn btn-sm" disabled={busy} onclick={() => checkIn('cancel')}
								>Cancel it and check in</button
							>
						</CheckinConflict>
					{/if}
					<button class="btn btn-primary w-full" disabled={busy || waiting || (!!r && !categoryId)}
						>{primary}</button
					>
				</form>
			{/if}
		</div>
	{/if}

	{#if itemId !== null}
		<a
			href="/items/{itemId}"
			class="flex min-h-11 items-center text-sm font-medium underline"
			onclick={(e) => {
				e.preventDefault();
				onclose();
				goto(`/items/${itemId}`);
			}}>Open its page</a
		>
	{:else if r?.url}
		<a
			href={r.url}
			target="_blank"
			rel="noopener noreferrer"
			class="flex min-h-10 items-center gap-1 text-sm font-medium underline"
		>
			View on {PROVIDER_LABELS[r.provider]}
			<Icon name="external" size={14} />
		</a>
	{/if}
</div>
