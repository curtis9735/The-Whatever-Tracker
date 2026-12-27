<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import ListenBrainzCard from './ListenBrainzCard.svelte';
	import Icon from '$lib/components/Icon.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { ago } from '$lib/time-ago';
	import { sharingWarning } from './sharing-warning';

	let { data, form } = $props();

	type Status = NonNullable<typeof data.account>;

	// The status while the page is open: the load data, refreshed by polling while something runs.
	// Assigned by the poll below; follows the load data again whenever that is reloaded.
	let live = $derived<Status | null>(data.account);
	const a = $derived(live);
	const running = $derived(!!a && a.state !== 'idle');
	/** Stuck on an error (the list one aside, which doesn't stop the reading): nothing is moving */
	const stuck = $derived(!!a?.error && a.error.code !== 'list');

	$effect(() => {
		if (!running) return;
		const ctrl = new AbortController(); // a poll still in flight when this stops must not land
		const t = setInterval(
			async () => {
				try {
					const res = await fetch('/api/lastfm/status', { cache: 'no-store', signal: ctrl.signal });
					if (!res.ok) return;
					const s = await res.json();
					if (!s.connected) {
						void invalidateAll();
						return;
					}
					const wasRunning = live?.state !== 'idle';
					live = s;
					// The import finished: the lists, counts and delete preview are new
					if (wasRunning && s.state === 'idle') void invalidateAll();
				} catch {
					/* offline for a moment: the next poll tries again */
				}
			},
			stuck ? 30_000 : 3000
		);
		return () => {
			clearInterval(t);
			ctrl.abort();
		};
	});

	const n = (v: number) => v.toLocaleString();
	const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

	const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

	const statusLine = $derived.by(() => {
		if (!a) return '';
		if (a.state === 'importing') {
			const p = a.progress;
			if (!p) return 'Importing…';
			return p.total
				? `Importing… ${n(p.done)} of ${plural(p.total, 'play', 'plays')} (${a.percent ?? 0}%) · ${plural(p.albums, 'album', 'albums')} so far`
				: `Importing… ${plural(p.done, 'play', 'plays')} · ${plural(p.albums, 'album', 'albums')} so far`;
		}
		if (a.state === 'syncing') return 'Checking for new plays…';
		if (a.state === 'naming') return `Filling in track names…${a.percent !== null ? ` ${a.percent}%` : ''}`;
		const parts = ['Up to date', plural(a.plays, 'play', 'plays'), plural(a.albums, 'album', 'albums')];
		if (a.lastSyncAt) parts.push(`last synced ${ago(a.lastSyncAt)}`);
		return parts.join(' · ');
	});

	// --- Connect form ---
	const defaultPick = $derived(
		String(
			data.lists.find((l) => l.isDefault)?.id ??
				(data.lists.some((l) => l.hasAlbumKind) ? data.lists.find((l) => l.hasAlbumKind)!.id : 'new')
		)
	);
	// Only the starting choice: the user's pick must not jump when the lists reload
	let pick = $state(untrack(() => defaultPick));
	// The list picked for saving follows the connected account's, until the user changes it
	let savePick = $derived(String(data.account?.categoryId ?? ''));

	const connectWarning = $derived(sharingWarning(data.lists, pick));
	const saveWarning = $derived(
		a && savePick !== String(a.categoryId ?? '') ? sharingWarning(data.lists, savePick) : null
	);

	let busy = $state('');

	// "Delete all imported listening" takes two steps: the first button asks for these counts, which show
	// the confirm step. Forgotten when the page's data or a form's result changes, as they may be old then
	let deletePreview = $derived.by<{ logs: number; items: number } | null>(() => {
		void data;
		void form;
		return null;
	});
</script>

{#snippet deleteImported()}
	<form
		method="POST"
		action="?/previewDelete"
		use:enhance={() => {
			busy = 'preview';
			return async ({ result, update }) => {
				// Not through update(): that reloads the page's data, which would drop the counts again
				if (result.type === 'success') {
					deletePreview = result.data?.deletePreview as typeof deletePreview;
				} else await update();
				busy = '';
			};
		}}
		class="flex flex-wrap items-center gap-3"
	>
		<button class="btn btn-danger" disabled={busy === 'preview' || !!deletePreview}>
			<Icon name="trash" size={16} /> Delete all imported listening
		</button>
		<span class="text-sm text-muted">
			{busy === 'preview' ? 'Counting…' : 'Shows what would go before anything is deleted.'}
		</span>
	</form>
	<!-- The status region is always there, so that its text is announced when it arrives -->
	<div role="status">
		{#if deletePreview}
			<p class="warn-box mt-3">
				{`Delete all imported listening (last.fm, ListenBrainz and Plex)? This removes ${plural(deletePreview.logs, 'listening log', 'listening logs')} and ${plural(deletePreview.items, 'album', 'albums')} the import added that nobody has changed since. Days you added something to (a rating, note or photo, say) are kept as ordinary logs. Other albums stay, and any status the import changed is put back. last.fm and ListenBrainz are disconnected. Plex songs you play later still count while Music plays is on.`}
			</p>
		{/if}
	</div>
	<!-- Below the first button, so a double tap on that one can't land on the one that deletes -->
	{#if deletePreview}
		<form
			method="POST"
			action="?/deleteImported"
			use:enhance={() => {
				busy = 'delete';
				return async ({ update }) => {
					await update();
					busy = '';
				};
			}}
			class="mt-3 flex flex-wrap gap-3"
		>
			<button type="button" class="btn" onclick={() => (deletePreview = null)}>Cancel</button>
			<button class="btn btn-danger" disabled={busy === 'delete'}>Yes, delete it all</button>
		</form>
	{/if}
{/snippet}

<svelte:head><title>Listening · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-3xl space-y-6">
	<PageHeader title="Listening" back={{ href: '/settings', label: 'Settings' }} />

	<p class="text-sm text-muted">
		Songs you play on Plex are included when Plex is connected and its
		<a class="underline" href="/settings">Music plays</a> setting is on.
	</p>

	{#if form?.connected}<p class="ok-box" role="status">{form.connected}</p>{/if}
	{#if form?.disconnected}<p class="ok-box" role="status">{form.disconnected}</p>{/if}
	{#if form?.deleted}
		<p class="ok-box" role="status">
			{`Removed ${plural(form.deleted.logs, 'listening log', 'listening logs')} and ${plural(form.deleted.items, 'album', 'albums')}. last.fm and ListenBrainz are disconnected.`}
		</p>
	{/if}

	{#if !data.lastfmReady && !a}
		<section class="card space-y-2 p-4 sm:p-5">
			<p class="text-sm text-muted">
				last.fm isn't set up yet. Ask an admin to add an API key.
				{#if data.isAdmin}
					<a class="underline" href="/settings#integrations">Add it under Online lookups.</a>
				{/if}
			</p>
		</section>
	{:else if !a}
		<section class="card space-y-4 p-4 sm:p-5">
			<p class="text-sm text-muted">
				Every album you've listened to becomes part of a list, and each listening day becomes a log in your
				Journal. Your plays count as your own progress, also on lists you share.
			</p>
			<form
				method="POST"
				action="?/connect"
				use:enhance={() => {
					busy = 'connect';
					return async ({ update }) => {
						await update({ reset: false });
						busy = '';
					};
				}}
				class="space-y-4"
			>
				<div>
					<label class="label" for="username">last.fm username</label>
					<input
						class="input"
						id="username"
						name="username"
						value={form?.username ?? ''}
						pattern={String.raw`[A-Za-z][\w\-]{1,14}`}
						maxlength="15"
						autocomplete="off"
						autocapitalize="off"
						required
					/>
					<p class="hint">
						Your profile's listening history has to be public. Only you see your username here.
					</p>
				</div>
				<div>
					<label class="label" for="category">Put albums in</label>
					<select class="input" id="category" name="category" bind:value={pick}>
						{#each data.lists as l (l.id)}
							<option value={String(l.id)}>{l.icon} {l.name}{l.own ? '' : ` · ${l.ownerName}'s list`}</option>
						{/each}
						<option value="new">+ Create a 'Music' list</option>
					</select>
					{#if connectWarning}<p class="warn-box mt-2" role="status">{connectWarning}</p>{/if}
				</div>
				{#if form?.connectError}<p class="error-box" role="alert">{form.connectError}</p>{/if}
				<button class="btn btn-primary" disabled={busy === 'connect'}>
					<Icon name="music" size={16} />
					{busy === 'connect' ? 'Checking…' : 'Connect and import'}
				</button>
			</form>
		</section>
	{:else}
		<section class="card space-y-3 p-4 sm:p-5">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 class="font-display text-lg font-bold">Connected as {a.username}</h2>
				<form
					method="POST"
					action="?/sync"
					use:enhance={() =>
						async ({ update }) =>
							update({ reset: false })}
				>
					<button class="btn btn-sm" disabled={running && !stuck}
						><Icon name="refresh" size={14} /> Sync now</button
					>
				</form>
			</div>
			{#if running && !stuck}
				<div
					class="h-2 overflow-hidden rounded-full bg-surface-2"
					role="progressbar"
					aria-label="Import progress"
					aria-valuemin="0"
					aria-valuemax="100"
					aria-valuenow={a.percent ?? undefined}
				>
					<div
						class="h-full rounded-full bg-accent transition-all {a.percent === null
							? 'w-1/4 animate-pulse'
							: ''}"
						style={a.percent !== null ? `width: ${a.percent}%` : ''}
					></div>
				</div>
			{/if}
			<p class="text-sm text-muted">{statusLine}</p>
			{#if a.error}
				<p class="error-box" role="alert">
					{a.error.message}{a.error.retryAt ? ` Will try again at ${clock(a.error.retryAt)}.` : ''}
				</p>
			{/if}
			{#if form?.syncError}<p class="error-box" role="alert">{form.syncError}</p>{/if}
			{#if a.removedCount}
				<form
					method="POST"
					action="?/readd"
					use:enhance={() =>
						async ({ update }) =>
							update({ reset: false })}
					class="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-sm text-muted"
				>
					<span>
						{`${plural(a.removedCount, 'album', 'albums')} you removed ${a.removedCount === 1 ? "isn't" : "aren't"} re-added.`}
					</span>
					<button class="btn btn-sm">Re-add {a.removedCount === 1 ? 'it' : 'them'}</button>
				</form>
			{/if}
			{#if form?.readded !== undefined}
				<p class="ok-box" role="status">{`Brought back ${plural(form.readded, 'album', 'albums')}.`}</p>
			{/if}
		</section>

		<section class="card p-4 sm:p-5">
			<h2 class="font-display mb-3 text-lg font-bold">Sync settings</h2>
			<form
				method="POST"
				action="?/save"
				use:enhance={() =>
					async ({ update }) =>
						update({ reset: false })}
				class="space-y-4"
			>
				<div>
					<label class="label" for="save-category">Put albums in</label>
					<select class="input" id="save-category" name="category" bind:value={savePick}>
						{#each data.lists as l (l.id)}
							<option value={String(l.id)}>{l.icon} {l.name}{l.own ? '' : ` · ${l.ownerName}'s list`}</option>
						{/each}
						{#if a.categoryId === null || !data.lists.some((l) => l.id === a.categoryId)}
							<option value={String(a.categoryId ?? '')} disabled>(no list)</option>
						{/if}
					</select>
					{#if saveWarning}<p class="warn-box mt-2" role="status">{saveWarning}</p>{/if}
					<p class="hint">Albums already in a list stay where they are.</p>
				</div>
				<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
					<div>
						<label class="label" for="syncEvery">Sync</label>
						<select class="input" id="syncEvery" name="syncEvery" value={a.syncEvery}>
							<option value="hourly">Every hour</option>
							<option value="daily">Once a day</option>
						</select>
					</div>
					<div>
						<label class="label" for="journalMode">Listening in the Journal</label>
						<select class="input" id="journalMode" name="journalMode" value={a.journalMode}>
							<option value="group">Grouped by day</option>
							<option value="hide">Hidden</option>
							<option value="all">Every album</option>
						</select>
					</div>
				</div>
				{#if form?.saveError}<p class="error-box" role="alert">{form.saveError}</p>{/if}
				{#if form?.saved}<p class="ok-box" role="status">Saved.</p>{/if}
				<button class="btn btn-primary">Save</button>
			</form>
		</section>

		<section class="card space-y-4 p-4 sm:p-5">
			<h2 class="font-display text-lg font-bold">Stop or start over</h2>
			<form
				method="POST"
				action="?/disconnect"
				use:enhance={({ cancel }) => {
					if (!confirm(`Stop syncing ${a.username}? Everything imported so far stays.`)) cancel();
					return async ({ update }) => update();
				}}
				class="flex flex-wrap items-center gap-3"
			>
				<button class="btn">Stop syncing</button>
				<span class="text-sm text-muted">Forgets the username and keeps everything imported.</span>
			</form>
			<div class="border-t border-border pt-4">{@render deleteImported()}</div>
		</section>
	{/if}

	<ListenBrainzCard
		account={data.listenbrainz}
		lists={data.lists}
		newestPlayUts={data.newestPlayUts}
		lastfmCategoryId={data.account?.categoryId ?? null}
		{form}
	/>

	<!-- With last.fm connected, the same button is under "Stop or start over" -->
	{#if !a && data.imported}
		<section class="card space-y-3 p-4 sm:p-5">
			<h2 class="font-display text-lg font-bold">Imported listening</h2>
			<p class="text-sm text-muted">
				Your imported listening is still here.
				{#if data.lastfmReady}
					If some came from last.fm, delete it before connecting a different last.fm user.
				{/if}
			</p>
			{@render deleteImported()}
		</section>
	{/if}
</div>
