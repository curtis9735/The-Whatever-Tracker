<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import Icon from '$lib/components/Icon.svelte';
	import { ago } from '$lib/time-ago';

	type Status = {
		username: string;
		categoryId: number | null;
		categoryName: string | null;
		status: 'importing' | 'idle' | 'error';
		error: { code: string; message: string; retryAt: number | null } | null;
		readBackTo: number | null;
		found: number;
		skipped: number;
		added: number;
		lastSyncAt: number | null;
	};
	type TargetList = {
		id: number;
		name: string;
		icon: string;
		own: boolean;
		ownerName: string | null;
		isDefault: boolean;
		hasAlbumKind: boolean;
		otherPeople: string[];
	};
	// The form results are this card's own (lb-prefixed keys); the page passes the whole result
	type LbForm = {
		lbConnectError?: string;
		lbUsername?: string;
		lbConnected?: string;
		lbDisconnected?: string;
		lbSaveError?: string;
		lbSaved?: boolean;
		lbSyncError?: string;
	} | null;

	let {
		account,
		lists,
		newestPlayUts,
		lastfmCategoryId,
		form
	}: {
		account: Status | null;
		lists: TargetList[];
		newestPlayUts: number | null;
		lastfmCategoryId: number | null;
		form: LbForm;
	} = $props();

	// The status while the page is open: the load data, refreshed by polling while importing.
	let live = $derived<Status | null>(account);
	const a = $derived(live);
	const importing = $derived(a?.status === 'importing');
	/** Stuck on an error (the list one aside, which doesn't stop the reading): nothing is moving */
	const stuck = $derived(!!a?.error && a.error.code !== 'list');

	$effect(() => {
		if (!importing) return;
		const ctrl = new AbortController(); // a poll still in flight when this stops must not land
		const t = setInterval(
			async () => {
				try {
					const res = await fetch('/api/listenbrainz/status', { cache: 'no-store', signal: ctrl.signal });
					if (!res.ok) return;
					const s = await res.json();
					if (!s.connected) {
						void invalidateAll();
						return;
					}
					const was = live?.status === 'importing';
					live = s;
					// The import finished: the counts elsewhere on the page are new
					if (was && s.status !== 'importing') void invalidateAll();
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
	const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	const day = (uts: number) =>
		new Date(uts * 1000).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });

	const badge = $derived(
		!a
			? ''
			: a.status === 'error' && a.error?.code !== 'list'
				? 'Needs a look'
				: a.status === 'importing'
					? 'Importing'
					: a.error
						? 'Needs a list'
						: 'Up to date'
	);
	const statusLine = $derived.by(() => {
		if (!a) return '';
		if (importing) {
			return a.readBackTo ? `Importing… read back to ${day(a.readBackTo)}` : 'Importing…';
		}
		return a.lastSyncAt ? `Last synced ${ago(a.lastSyncAt)}` : 'Waiting for the first sync';
	});

	// --- Connect form ---
	const defaultPick = $derived(
		String(
			(lastfmCategoryId !== null && lists.some((l) => l.id === lastfmCategoryId) ? lastfmCategoryId : null) ??
				lists.find((l) => l.isDefault)?.id ??
				(lists.some((l) => l.hasAlbumKind) ? lists.find((l) => l.hasAlbumKind)!.id : 'new')
		)
	);
	// Only the starting choice: the user's pick must not jump when the lists reload
	let pick = $state(untrack(() => defaultPick));
	let mode = $state<'after' | 'all'>('after');
	let savePick = $derived(String(account?.categoryId ?? ''));

	function warning(id: string) {
		const l = lists.find((x) => String(x.id) === id);
		if (!l || !l.otherPeople.length) return null;
		const names = l.otherPeople.join(' and ');
		return l.own
			? `${names} can see this list, so your albums will appear for them too.`
			: `This adds your albums to ${l.ownerName}'s list. ${names} and anyone else it's shared with will see them, without your plays.`;
	}
	const connectWarning = $derived(warning(pick));
	const saveWarning = $derived(a && savePick !== String(a.categoryId ?? '') ? warning(savePick) : null);

	let busy = $state('');
</script>

{#if form?.lbConnected}<p class="ok-box" role="status">{form.lbConnected}</p>{/if}
{#if form?.lbDisconnected}<p class="ok-box" role="status">{form.lbDisconnected}</p>{/if}

{#if !a}
	<section class="card space-y-4 p-4 sm:p-5">
		<h2 class="font-semibold">ListenBrainz</h2>
		<p class="text-sm text-muted">
			Free. Connect Spotify on
			<a
				class="text-accent underline"
				href="https://listenbrainz.org/settings/music-services/details/"
				target="_blank"
				rel="noopener noreferrer">listenbrainz.org</a
			> first.
		</p>
		<form
			method="POST"
			action="?/lbConnect"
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
				<label class="label" for="lb-username">ListenBrainz username</label>
				<input
					class="input"
					id="lb-username"
					name="username"
					value={form?.lbUsername ?? ''}
					maxlength="64"
					autocomplete="off"
					autocapitalize="off"
					required
				/>
				<p class="hint">Your listens have to be public. Only you see your username here.</p>
			</div>
			<div>
				<label class="label" for="lb-category">Put albums in</label>
				<select class="input" id="lb-category" name="category" bind:value={pick}>
					{#each lists as l (l.id)}
						<option value={String(l.id)}>{l.icon} {l.name}{l.own ? '' : ` · ${l.ownerName}'s list`}</option>
					{/each}
					<option value="new">+ Create a 'Music' list</option>
				</select>
				{#if connectWarning}<p class="warn-box mt-2" role="status">{connectWarning}</p>{/if}
			</div>
			{#if newestPlayUts !== null}
				<fieldset class="min-w-0">
					<legend class="label">Bring in past listens</legend>
					<div class="grid grid-cols-1 gap-2">
						<label class="flex min-w-0 items-start gap-2 text-sm">
							<input type="radio" name="mode" value="after" bind:group={mode} class="mt-1" />
							<span class="min-w-0">
								Only after your last play
								<span class="block text-xs text-muted">Starts {day(newestPlayUts)}. Nothing can overlap.</span
								>
							</span>
						</label>
						<label class="flex min-w-0 items-start gap-2 text-sm">
							<input type="radio" name="mode" value="all" bind:group={mode} class="mt-1" />
							<span class="min-w-0">
								Everything ListenBrainz has
								<span class="block text-xs text-muted">Fills gaps. Plays already here are skipped.</span>
							</span>
						</label>
					</div>
				</fieldset>
			{:else}
				<input type="hidden" name="mode" value="all" />
				<p class="hint">Brings in everything ListenBrainz has.</p>
			{/if}
			{#if form?.lbConnectError}<p class="error-box" role="alert">{form.lbConnectError}</p>{/if}
			<button class="btn btn-primary" disabled={busy === 'connect'}>
				<Icon name="music" size={16} />
				{busy === 'connect' ? 'Checking…' : 'Connect'}
			</button>
		</form>
	</section>
{:else}
	<section class="card space-y-3 p-4 sm:p-5">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 class="min-w-0 font-semibold break-words">
				ListenBrainz · {a.username}
				<span class="badge ml-1 align-middle">{badge}</span>
			</h2>
			<form
				method="POST"
				action="?/lbSync"
				use:enhance={() =>
					async ({ update }) => {
						await update({ reset: false });
						void invalidateAll();
					}}
			>
				<button class="btn btn-sm" disabled={importing && !stuck}
					><Icon name="refresh" size={14} /> Sync now</button
				>
			</form>
		</div>
		<div class="grid grid-cols-3 gap-2 text-center">
			{#each [['Found', a.found], ['Already here', a.skipped], ['Added', a.added]] as [label, v] (label)}
				<div class="min-w-0 rounded-xl bg-surface-2 px-2 py-2">
					<div class="text-lg font-semibold">{n(Number(v))}</div>
					<div class="truncate text-xs text-muted">{label}</div>
				</div>
			{/each}
		</div>
		{#if importing && !stuck}
			<div
				class="h-2 overflow-hidden rounded-full bg-surface-2"
				role="progressbar"
				aria-label="Import progress"
			>
				<div class="h-full w-1/4 animate-pulse rounded-full bg-accent"></div>
			</div>
		{/if}
		<p class="text-sm text-muted">{statusLine}</p>
		{#if a.error}
			<p class="error-box" role="alert">
				{a.error.message}{a.error.retryAt ? ` Will try again at ${clock(a.error.retryAt)}.` : ''}
			</p>
		{/if}
		{#if form?.lbSyncError}<p class="error-box" role="alert">{form.lbSyncError}</p>{/if}

		<form
			method="POST"
			action="?/lbSave"
			use:enhance={() =>
				async ({ update }) =>
					update({ reset: false })}
			class="space-y-3 border-t border-border pt-3"
		>
			<div>
				<label class="label" for="lb-save-category">Put albums in</label>
				<select class="input" id="lb-save-category" name="category" bind:value={savePick}>
					{#each lists as l (l.id)}
						<option value={String(l.id)}>{l.icon} {l.name}{l.own ? '' : ` · ${l.ownerName}'s list`}</option>
					{/each}
					{#if a.categoryId === null || !lists.some((l) => l.id === a.categoryId)}
						<option value={String(a.categoryId ?? '')} disabled>(no list)</option>
					{/if}
				</select>
				{#if saveWarning}<p class="warn-box mt-2" role="status">{saveWarning}</p>{/if}
				<p class="hint">Albums already in a list stay where they are.</p>
			</div>
			{#if form?.lbSaveError}<p class="error-box" role="alert">{form.lbSaveError}</p>{/if}
			{#if form?.lbSaved}<p class="ok-box" role="status">Saved.</p>{/if}
			<button class="btn btn-primary">Save</button>
		</form>

		<form
			method="POST"
			action="?/lbDisconnect"
			use:enhance={({ cancel }) => {
				if (!confirm(`Disconnect ${a.username}? Plays already imported stay.`)) cancel();
				return async ({ update }) => update();
			}}
			class="flex flex-wrap items-center gap-3 border-t border-border pt-3"
		>
			<button class="btn">Disconnect</button>
			<span class="min-w-0 text-sm text-muted">Forgets the username and keeps every play imported.</span>
		</form>
	</section>
{/if}
