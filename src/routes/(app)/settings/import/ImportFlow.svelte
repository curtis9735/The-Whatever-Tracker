<script lang="ts">
	import { onDestroy } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { page } from '$app/state';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import { formatDate } from '$lib/dates';
	import type { JobStatus } from '$lib/import/job-types';
	import { categoryVars } from '$lib/kinds';
	import type { LayoutData } from '../../$types';
	import { reviewTotals } from './review';
	import ReviewList from './ReviewList.svelte';

	let { token, label }: { token: string; label: string } = $props();

	let status = $state<JobStatus | null>(null);
	let failure = $state('');
	let polling = $state(true);
	/** The list picked for each kind (a list id as text, or 'new') */
	let picks = $state<Record<string, string>>({});
	let includeUnmatched = $state(false);
	let starting = $state(false);

	// Only for an import that is gone through title by title (the preview has `titles`)
	/** The start date asked for, '' for everything */
	let since = $state('');
	/** The start date the preview on screen was made with */
	let shownSince = $state('');
	/** Keys of the unticked titles */
	const excluded = new SvelteSet<string>();
	let reviewed = $state(false);
	let sinceError = $state('');
	let sinceTimer: ReturnType<typeof setTimeout> | undefined;
	let sinceRequest: AbortController | undefined;

	const n = (v: number) => v.toLocaleString();
	const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

	const statusUrl = (from: string) =>
		`/settings/import/status?token=${encodeURIComponent(token)}${from ? `&since=${from}` : ''}`;

	/** Shows a status. A new preview keeps the lists already picked */
	function show(s: JobStatus, from: string) {
		if (s.state === 'ready') {
			for (const l of s.preview.lists) {
				picks[l.kind] ??= l.options[0] ? String(l.options[0].id) : 'new';
			}
			if (s.preview.titles) reviewed = true;
			shownSince = from;
		}
		status = s;
		if (s.state === 'ready' || s.state === 'done' || s.state === 'error' || s.state === 'expired') {
			polling = false;
		}
	}

	async function poll(signal: AbortSignal) {
		try {
			const from = since;
			const res = await fetch(statusUrl(from), {
				cache: 'no-store',
				signal
			});
			if (!res.ok) return;
			const s = (await res.json()) as JobStatus;
			if (signal.aborted) return;
			show(s, from);
		} catch {
			/* offline for a moment: the next poll tries again */
		}
	}

	$effect(() => {
		if (!polling) return;
		const ctrl = new AbortController(); // a poll still in flight when this stops must not land
		const tick = () => poll(ctrl.signal);
		void tick();
		const t = setInterval(tick, 1000);
		return () => {
			clearInterval(t);
			ctrl.abort();
		};
	});

	const now = new Date();
	const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
		.map((v) => String(v).padStart(2, '0'))
		.join('-');

	function stopSince() {
		clearTimeout(sinceTimer);
		sinceRequest?.abort(); // an older answer must not land
	}
	onDestroy(stopSince);

	/** Asks for the preview again from another start date, after `wait` ms (a date can be typed in parts) */
	function changeSince(value: string, wait = 0) {
		stopSince();
		since = value;
		sinceError = '';
		if (value === shownSince) return;
		if (value > today) {
			sinceError = 'Pick today or an earlier day.';
			return;
		}
		if (value && value < '1900') return; // the year is still being typed
		sinceTimer = setTimeout(() => void refetch(value), wait);
	}

	async function refetch(from: string) {
		const ctrl = (sinceRequest = new AbortController());
		try {
			const res = await fetch(statusUrl(from), { cache: 'no-store', signal: ctrl.signal });
			if (!res.ok) throw new Error();
			const s = (await res.json()) as JobStatus;
			if (ctrl.signal.aborted) return;
			show(s, from);
			// The server may have to look the titles up again (after a restart)
			if (s.state === 'matching' || s.state === 'importing') polling = true;
		} catch {
			if (!ctrl.signal.aborted) sinceError = 'Could not update the list for that date.';
		}
	}

	async function start() {
		starting = true;
		failure = '';
		try {
			const res = await fetch('/settings/import/status', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					token,
					lists: picks,
					includeUnmatched,
					...(reviewed ? { since: shownSince || null, exclude: [...excluded] } : {})
				})
			});
			if (!res.ok) {
				failure = (await res.json().catch(() => ({}))).message ?? 'Could not start the import.';
				return;
			}
			status = { state: 'importing', done: 0, total: 0 };
			polling = true;
		} catch {
			failure = 'Could not reach the server. Try again.';
		} finally {
			starting = false;
		}
	}

	/** The person's lists, for the color and icon of the one picked */
	const myLists = $derived((page.data as LayoutData).categories);

	const pct = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0);
	const readyStatus = $derived(status?.state === 'ready' ? status : null);
	const unmatchedTotal = $derived(readyStatus?.preview.kinds.reduce((a, k) => a + k.unmatched, 0) ?? 0);
	const titles = $derived(readyStatus?.preview.titles);
	/** The date picked isn't the one on screen yet */
	const stale = $derived(!!titles && since !== shownSince);
	const nothingTicked = $derived(
		!!titles && titles.every((r) => excluded.has(r.key)) && !(includeUnmatched && unmatchedTotal)
	);
</script>

{#if failure}<p class="error-box" role="alert">{failure}</p>{/if}

{#if !status || status.state === 'matching'}
	<div class="card space-y-3 p-5" aria-live="polite">
		<p class="font-display text-lg font-bold">Looking up your titles…</p>
		{#if status?.state === 'matching' && status.total}
			<progress class="w-full accent-[var(--accent)]" max={status.total} value={status.done}></progress>
			<p class="text-sm text-muted">
				{n(status.done)} of {n(status.total)} ({pct(status.done, status.total)}%). You can leave this page and
				come back; nothing is saved until you import.
			</p>
		{:else}
			<p class="text-sm text-muted">Reading your file…</p>
		{/if}
	</div>
{:else if status.state === 'error'}
	<div class="card space-y-3 p-5">
		<p class="error-box" role="alert">{status.message}</p>
		<div class="flex gap-2">
			{#if status.message.startsWith('The import stopped')}
				<button class="btn btn-primary" onclick={start} disabled={starting}>Run it again</button>
			{/if}
			<a class="btn" href="/settings/import">Start over</a>
		</div>
	</div>
{:else if status.state === 'expired'}
	<div class="card space-y-3 p-5">
		<p class="error-box" role="alert">This upload expired. Choose the file again.</p>
		<a class="btn" href="/settings/import">Start over</a>
	</div>
{:else if status.state === 'importing'}
	<div class="card space-y-3 p-5" aria-live="polite">
		<p class="font-display text-lg font-bold">Importing…</p>
		<progress class="w-full accent-[var(--accent)]" max={status.total || 1} value={status.done}></progress>
		<p class="text-sm text-muted">
			{status.total ? `${n(status.done)} of ${n(status.total)} titles` : 'Starting…'}
		</p>
	</div>
{:else if status.state === 'done'}
	{@const r = status.result}
	<div class="card space-y-3 p-5">
		<p class="ok-box" role="status">Import finished.</p>
		{#each r.kinds as k (k.kind)}
			<div>
				<p class="font-display font-bold">{k.label}</p>
				<ul class="text-sm">
					<li>
						<strong>{n(k.newItems)}</strong> new, <strong>{n(k.updatedItems)}</strong> updated,
						<strong>{n(k.existingItems - k.updatedItems)}</strong> already up to date
					</li>
					<li>
						<strong>{n(k.logsAdded)}</strong>{k.logsAdded === 1 ? ' log added' : ' logs added'}{k.logsSkipped
							? `, ${n(k.logsSkipped)} already imported`
							: ''}
					</li>
					{#if k.ratings}<li>
							<strong>{n(k.ratings)}</strong>{k.ratings === 1 ? ' rating' : ' ratings'}
						</li>{/if}
					{#if k.planned}<li><strong>{n(k.planned)}</strong> added as planned</li>{/if}
					{#if k.episodesAdded}
						<li>
							<strong>{n(k.episodesAdded)}</strong>{k.episodesAdded === 1
								? ' episode marked watched'
								: ' episodes marked watched'}{k.episodesSkipped
								? `, ${n(k.episodesSkipped)} already there`
								: ''}
						</li>
					{/if}
					{#if k.notes}<li><strong>{n(k.notes)}</strong> with notes</li>{/if}
				</ul>
			</div>
		{/each}
		{#if r.createdLists.length}<p class="text-sm">New lists: {r.createdLists.join(', ')}</p>{/if}
		{#if r.skippedUnmatched}
			<p class="text-sm text-muted">
				{plural(r.skippedUnmatched, 'title was', 'titles were')} not found and left out.
			</p>
		{/if}
		<a class="btn btn-primary" href="/">Go to your tracker</a>
	</div>
{:else if readyStatus}
	{@const p = readyStatus.preview}
	<div class="card space-y-4 p-5">
		<p class="text-sm text-muted">
			This is what the {label} import will do. Nothing has been imported yet.
		</p>
		{#each p.warnings as w (w)}<p class="warn-box" role="status">{w}</p>{/each}

		{#if titles}
			<p class="bg-bg rounded-[14px] p-3 text-sm">
				Netflix doesn't say how much you watched, so untick anything you didn't finish or that someone else
				watched.
			</p>
			<div>
				<label class="label" for="import-since">Only bring in what I watched since</label>
				<div class="flex flex-wrap items-center gap-2">
					<input
						id="import-since"
						class="input min-w-0 flex-1"
						type="date"
						max={today}
						value={since}
						oninput={(e) => changeSince(e.currentTarget.value, 600)}
					/>
					{#if since}
						<button type="button" class="btn" onclick={() => changeSince('')}>Show everything</button>
					{/if}
				</div>
				<p class="hint" role="status">
					{#if stale}
						{sinceError ? 'The list below has not changed.' : 'Updating the list…'}
					{:else if shownSince}
						Showing what you watched on or after {formatDate(shownSince)}.
					{:else}
						Showing everything in the file.
					{/if}
				</p>
				{#if sinceError}
					<div class="error-box mt-2 flex flex-wrap items-center gap-2" role="alert">
						<span class="mr-auto">{sinceError}</span>
						{#if since <= today}
							<button type="button" class="btn btn-sm" onclick={() => changeSince(since)}>Try again</button>
						{/if}
					</div>
				{/if}
			</div>
			{#if !titles.length && shownSince}
				<p class="text-sm text-muted">No matched titles were watched since that day.</p>
			{/if}
		{/if}

		{#each p.kinds as k (k.kind)}
			{@const lists = p.lists.find((l) => l.kind === k.kind)}
			{@const rows = titles?.filter((r) => r.kind === k.kind)}
			{@const sums = rows ? { ...k, ...reviewTotals(rows, excluded) } : k}
			<section class="border-border space-y-3 border-t pt-4">
				<h2 class="font-display text-lg font-bold">{k.label}</h2>
				<dl class="bg-bg grid grid-cols-2 gap-x-4 gap-y-2 rounded-[14px] p-3 text-sm sm:grid-cols-3">
					<div>
						<dt class="text-xs text-muted">Matched</dt>
						<dd class="tabular-nums">{n(sums.items)}</dd>
					</div>
					<div>
						<dt class="text-xs text-muted">Not found</dt>
						<dd class="tabular-nums">{n(k.unmatched)}</dd>
					</div>
					<div>
						<dt class="text-xs text-muted">New items</dt>
						<dd class="tabular-nums">{n(sums.newItems)}</dd>
					</div>
					<div>
						<dt class="text-xs text-muted">Logs to add</dt>
						<dd class="tabular-nums">{n(sums.logsAdded)}</dd>
					</div>
					{#if !titles}
						<div>
							<dt class="text-xs text-muted">Ratings</dt>
							<dd class="tabular-nums">{n(k.ratings)}</dd>
						</div>
						<div>
							<dt class="text-xs text-muted">Watchlist</dt>
							<dd class="tabular-nums">{n(k.planned)}</dd>
						</div>
					{/if}
					{#if k.episodesAdded || k.episodesSkipped}
						<div>
							<dt class="text-xs text-muted">Episodes</dt>
							<dd class="tabular-nums">{n(sums.episodesAdded)}</dd>
						</div>
					{/if}
					<div>
						<dt class="text-xs text-muted">Already here, unchanged</dt>
						<dd class="tabular-nums">{n(sums.existingItems - sums.updatedItems)}</dd>
					</div>
					<div>
						<dt class="text-xs text-muted">Already here, will be updated</dt>
						<dd class="tabular-nums">{n(sums.updatedItems)}</dd>
					</div>
				</dl>
				{#if lists}
					{@const list = myLists.find((c) => String(c.id) === picks[k.kind])}
					<label class="block text-sm">
						<span class="text-xs text-muted">Goes into</span>
						<span class="mt-1 flex items-center gap-2">
							{#if list}
								<span
									class="cat-fill flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px]"
									style={categoryVars(list.color)}><ListIcon icon={list.icon} size={20} /></span
								>
							{/if}
							<select class="input min-w-0 flex-1 py-2" bind:value={picks[k.kind]}>
								{#each lists.options as o (o.id)}
									<option value={String(o.id)}>{o.name} ({n(o.itemCount)} items)</option>
								{/each}
								<option value="new">New list: {lists.newName}</option>
							</select>
						</span>
					</label>
				{/if}
				{#if rows?.length}
					<ReviewList label={k.label} titles={rows} {excluded} />
				{/if}
			</section>
		{/each}

		{#if unmatchedTotal}
			<details class="text-sm">
				<summary class="cursor-pointer text-muted">
					{plural(unmatchedTotal, 'title', 'titles')} not found
				</summary>
				<ul class="mt-2 max-h-64 space-y-0.5 overflow-y-auto">
					{#each p.notFound as t}
						<li>{t.title}{t.year ? ` (${t.year})` : ''}</li>
					{/each}
				</ul>
			</details>
			<label class="flex items-start gap-2 text-sm">
				<input type="checkbox" class="mt-1" bind:checked={includeUnmatched} />
				<span>Also add the {plural(unmatchedTotal, 'title', 'titles')} not found, without details</span>
			</label>
		{/if}

		{#if p.unmatchedEpisodes?.length}
			<details class="text-sm">
				<summary class="cursor-pointer text-muted">
					{plural(p.unmatchedEpisodes.length, 'episode', 'episodes')} couldn't be matched
				</summary>
				<p class="mt-2">These are left out. You can mark them by hand on the show's page.</p>
				<ul class="mt-2 max-h-64 space-y-0.5 overflow-y-auto break-words">
					{#each p.unmatchedEpisodes as e}
						<li>{e.title}{e.date ? `, ${formatDate(e.date)}` : ''}</li>
					{/each}
				</ul>
			</details>
		{/if}

		<p class="text-xs text-muted">
			Things already in your tracker are updated, never duplicated: ratings you already set stay, a day is
			never logged twice, and it is safe to import the same file again.
		</p>
		<div class="flex gap-2">
			<button class="btn btn-primary" onclick={start} disabled={starting || stale || nothingTicked}>
				{starting ? 'Starting…' : 'Import now'}
			</button>
			<a class="btn" href="/settings/import">Choose another file</a>
		</div>
	</div>
{/if}
