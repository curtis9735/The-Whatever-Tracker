<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import InstallApp from '$lib/components/InstallApp.svelte';
	import IntegrationRow from '$lib/components/IntegrationRow.svelte';
	import ListIcon from '$lib/components/ListIcon.svelte';
	import PageHeader from '$lib/components/PageHeader.svelte';
	import { categoryVars } from '$lib/kinds';
	import { ago, eventTime } from '$lib/time-ago';
	import { clearCatalog, storageAvailable } from '$lib/offline/store';

	let { data, form } = $props();
	// Spreadsheets only go into the user's own lists (not ones shared with them)
	const ownLists = $derived(data.categories.filter((c) => c.access === 'owner'));

	const lastfm = $derived(data.lastfm.account);

	const plex = $derived(data.plex);
	let copied = $state(false);
	let urlInput = $state<HTMLInputElement>();
	async function copyUrl() {
		if (!plex.webhookUrl) return;
		try {
			await navigator.clipboard.writeText(plex.webhookUrl);
		} catch {
			urlInput?.select();
			document.execCommand('copy');
		}
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}
	const plexAction: import('@sveltejs/kit').SubmitFunction = ({ action, cancel }) => {
		if (
			action.search === '?/plexRegenerate' &&
			!confirm('Make a new address? The old one stops working, so paste the new one into Plex.')
		) {
			cancel();
			return;
		}
		if (
			action.search === '?/plexOff' &&
			!confirm('Turn off your webhook? Plex stops sending your plays until you turn it on again.')
		) {
			cancel();
			return;
		}
		return async ({ update }) => {
			copied = false;
			await update({ reset: false });
		};
	};
	// --- Summary rows of the collapsible cards ---
	const lookups = $derived(data.integrations.filter((i) => i.fields.length || i.enabled));
	const connected = $derived(lookups.filter((i) => i.enabled).length);
	const lookupsSummary = $derived(`${connected} of ${lookups.length} connected`);
	const plexFailed = (e: { at: number; result: string }) =>
		Date.now() - e.at < 2 * 86_400_000 && /^(Failed|Couldn't)/.test(e.result);
	const plexSummary = $derived(
		plex.enabled
			? plex.events.length
				? `On · last play ${ago(plex.events[0].at)}`
				: 'On · no plays yet'
			: plex.plexUsername || plex.viaUserId !== null
				? 'Off'
				: 'Not set up'
	);
	const newest = $derived(data.backups[0] ?? null);
	const backupSummary = $derived(
		newest ? `Last backup ${ago(new Date(newest.modified).getTime())}` : 'No backups yet'
	);

	// Open by default only when something needs attention. Only the starting state: reloading the
	// data must not fold or unfold a card the user has opened or closed.
	let lookupsOpen = $state(
		untrack(
			() =>
				connected === 0 ||
				!!(form && 'integration' in form && (form.integration as unknown) && 'error' in form && form.error)
		)
	);
	let plexOpen = $state(
		untrack(
			() =>
				(!plex.enabled && !plex.plexUsername && plex.viaUserId === null && plex.tmdbReady) ||
				plex.events.some(plexFailed)
		)
	);
	let backupsOpen = $state(
		untrack(
			() => !data.backups.length || Date.now() - new Date(data.backups[0].modified).getTime() > 2 * 86_400_000
		)
	);

	function size(n: number) {
		return n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`;
	}
</script>

{#snippet summaryRow(title: string, status: string)}
	<summary
		class="flex min-h-11 cursor-pointer list-none items-center gap-3 p-4 select-none sm:px-5 [&::-webkit-details-marker]:hidden"
	>
		<span class="min-w-0 flex-1">
			<span class="font-display block font-bold">{title}</span>
			<span class="block truncate text-sm text-muted">{status}</span>
		</span>
		<Icon name="chevron-down" size={18} class="shrink-0 text-muted transition group-open:rotate-180" />
	</summary>
{/snippet}

{#snippet backupRow(b: { name: string; size: number })}
	<li class="flex justify-between py-1">
		<span class="font-mono text-xs">{b.name}</span><span class="text-muted">{size(b.size)}</span>
	</li>
{/snippet}

<svelte:head><title>Settings · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-3xl space-y-8">
	<PageHeader title="Settings" />

	<!-- Phones only: the desktop sidebar has both links -->
	<div class="grid grid-cols-2 gap-3 md:hidden">
		<a href="/calendar" class="card flex items-center gap-3 p-3 hover:bg-surface-2">
			<span class="bg-bg flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
				><Icon name="calendar" size={18} /></span
			>
			<span class="min-w-0">
				<span class="font-display block text-sm font-bold">Calendar</span>
				<span class="block text-xs text-muted">Upcoming releases</span>
			</span>
		</a>
		<a href="/year/{data.review.year}" class="card flex items-center gap-3 p-3 hover:bg-surface-2">
			<span class="bg-bg flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
				><Icon name="sparkles" size={18} /></span
			>
			<span class="min-w-0">
				<span class="font-display block text-sm font-bold">Year in review</span>
				<span class="block text-xs text-muted"
					>{data.review.year + (data.review.finished ? ' in review' : ' so far')}</span
				>
			</span>
		</a>
	</div>

	<div class="space-y-3">
		<h2 class="section-title px-1">Account</h2>
		<section class="card divide-y divide-border">
			<div class="space-y-4 p-4 sm:p-5">
				<h3 class="font-display font-bold">Profile</h3>
				<p class="text-sm text-muted">
					Signed in as <strong>{data.user.username}</strong>{data.user.isAdmin ? ' (admin)' : ''}.
				</p>
				<form
					method="POST"
					action="?/profile"
					use:enhance={() =>
						async ({ update }) =>
							update({ reset: false })}
					class="flex flex-wrap items-end gap-2"
				>
					<div class="min-w-0 flex-1">
						<label class="label" for="displayName">Display name</label>
						<input
							class="input"
							id="displayName"
							name="displayName"
							value={data.user.displayName}
							maxlength="60"
						/>
					</div>
					<button class="btn btn-primary">Save</button>
				</form>
				{#if form?.profileMessage}<p class="error-box" role="alert">{form.profileMessage}</p>{/if}
				{#if form?.profileSaved}<p class="ok-box" role="status">Saved.</p>{/if}
			</div>

			<div class="space-y-4 p-4 sm:p-5">
				<form
					method="POST"
					action="?/password"
					use:enhance
					class="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
				>
					<div>
						<label class="label" for="current">Current password</label>
						<input
							class="input"
							id="current"
							name="current"
							type="password"
							autocomplete="current-password"
							required
						/>
					</div>
					<div>
						<label class="label" for="next">New password</label>
						<input
							class="input"
							id="next"
							name="next"
							type="password"
							autocomplete="new-password"
							minlength="12"
							required
						/>
					</div>
					<button class="btn">Change password</button>
				</form>
				{#if form?.passwordMessage}<p class="error-box" role="alert">{form.passwordMessage}</p>{/if}
				{#if form?.passwordSaved}<p class="ok-box" role="status">
						Password changed. Other devices were signed out.
					</p>{/if}
			</div>

			<div class="flex flex-wrap gap-2 p-4 sm:p-5">
				{#if data.user.isAdmin}
					<a class="btn" href="/admin/users"><Icon name="shield" size={16} /> Household</a>
				{/if}
				<!-- The phone's copy of the lists (offline logging) is wiped before signing out -->
				<form
					method="POST"
					action="/logout"
					onsubmit={async (e) => {
						e.preventDefault();
						const form = e.currentTarget;
						if (storageAvailable()) {
							await Promise.race([clearCatalog().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
						}
						form.submit();
					}}
				>
					<button class="btn"><Icon name="logout" size={16} /> Sign out</button>
				</form>
			</div>
		</section>
	</div>

	<div class="space-y-3">
		<h2 class="section-title px-1">Connections</h2>
		<div class="card divide-y divide-border">
			<details id="integrations" class="group scroll-mt-20" bind:open={lookupsOpen}>
				{@render summaryRow('Online lookups', lookupsSummary)}
				<div class="border-t border-border p-4 sm:p-5">
					<p class="mb-2 text-sm text-muted">
						Sources without a key are skipped by search.
						{#if data.user.isAdmin}
							Keys you save here take priority over ones set on the server. They're stored in the app's
							database (and its backups), and are never shown in full again.
						{:else}
							Only an admin can change keys.
						{/if}
					</p>
					{#if data.user.isAdmin}
						<details class="mb-2 text-sm text-muted">
							<summary class="cursor-pointer">For the person who runs the server</summary>
							<p class="mt-1">
								Keys can also be set as environment variables in the Portainer stack (shown as "Set on
								server"). A key saved here wins, and removing it brings the stack's value back.
							</p>
						</details>
					{/if}
					<ul class="divide-y divide-border">
						{#each data.integrations as i (i.id)}
							<IntegrationRow
								integration={i}
								isAdmin={data.user.isAdmin}
								result={form && 'integration' in form && form.integration === i.id ? form : null}
							/>
						{/each}
					</ul>
				</div>
			</details>

			<section class="p-4 sm:p-5">
				<h3 class="font-display mb-1 font-bold">Your listening</h3>
				{#if lastfm}
					<p class="mb-3 text-sm text-muted">
						Connected as <strong>{lastfm.username}</strong>{' · '}{lastfm.state === 'importing'
							? `Importing${lastfm.percent !== null ? ` ${lastfm.percent}%` : ''}`
							: lastfm.state === 'naming'
								? `Filling in track names${lastfm.percent !== null ? ` ${lastfm.percent}%` : ''}`
								: lastfm.lastSyncAt
									? `Last synced ${ago(lastfm.lastSyncAt)}`
									: 'Waiting for the first sync'}
					</p>
					<a class="btn" href="/settings/lastfm"><Icon name="music" size={16} /> Manage listening</a>
				{:else if data.listenbrainz}
					<p class="mb-3 text-sm text-muted">
						ListenBrainz as <strong>{data.listenbrainz.username}</strong>{' · '}{data.listenbrainz.status ===
						'importing'
							? 'Importing'
							: data.listenbrainz.lastSyncAt
								? `Last synced ${ago(data.listenbrainz.lastSyncAt)}`
								: 'Waiting for the first sync'}
					</p>
					<a class="btn" href="/settings/lastfm"><Icon name="music" size={16} /> Manage listening</a>
				{:else}
					<p class="mb-3 text-sm text-muted">
						Bring in what you listen to from ListenBrainz (free, records your Spotify plays) or last.fm: every
						album becomes part of a list, each listening day a log in your Journal.
					</p>
					<a class="btn" href="/settings/lastfm"><Icon name="music" size={16} /> Set up listening</a>
				{/if}
			</section>

			<details class="group" bind:open={plexOpen}>
				{@render summaryRow('Your Plex', plexSummary)}
				<div class="space-y-4 border-t border-border p-4 sm:p-5">
					<div>
						<p class="text-sm text-muted">
							Check in to what you play on Plex automatically: it shows as Watching now, pauses when you
							pause, and is marked watched when Plex says you've watched it. Plex only sends this with a Plex
							Pass, and only one person in the household needs to paste an address into Plex (plex.tv →
							Settings → Webhooks).
							{#if plex.viaOptions.length}Everyone else sets their Plex username and picks that person's
								address below.{/if}
						</p>
						{#if !plex.tmdbReady}
							<p class="mt-2 text-sm text-muted">
								TMDB isn't set up yet, so titles can't be matched. An admin needs to add a TMDB key.
								{#if data.user.isAdmin}
									<a class="underline" href="#integrations" onclick={() => (lookupsOpen = true)}
										>Add it under Online lookups.</a
									>
								{/if}
							</p>
						{/if}
					</div>

					<form method="POST" action="?/plexSettings" use:enhance={plexAction} class="space-y-3">
						<div>
							<label class="label" for="plexUsername">Your Plex username</label>
							<input
								class="input"
								id="plexUsername"
								name="plexUsername"
								value={plex.plexUsername ?? ''}
								maxlength="100"
								autocomplete="off"
								placeholder="Username"
							/>
							<p class="hint">
								Plays by this Plex account become your logs. Leave it blank to take everything that arrives at
								your own address.
							</p>
						</div>
						{#if plex.viaOptions.length}
							<div>
								<label class="label" for="plexVia">Plays come in through</label>
								<select class="input" id="plexVia" name="via">
									<option value="" selected={plex.viaUserId === null}>My own webhook</option>
									{#each plex.viaOptions as o (o.id)}
										<option value={o.id} selected={plex.viaUserId === o.id}>{o.name}'s webhook</option>
									{/each}
								</select>
								<p class="hint">
									If someone else in the household pasted their address into Plex, pick them here so your
									plays go to you. Plays are only matched to your Plex username at the address you choose.
								</p>
							</div>
						{/if}
						<div>
							<input type="hidden" name="musicPlaysShown" value="1" />
							<label class="flex items-center gap-2 text-sm">
								<input
									type="checkbox"
									name="musicPlays"
									checked={plex.musicPlays}
									class="h-4 w-4 accent-[var(--accent)]"
								/>
								Music plays
							</label>
							<p class="hint">
								Songs you play on Plex count in your <a class="underline" href="/settings/lastfm"
									>listening history</a
								>.
							</p>
						</div>
						{#if form?.plexSettingsError}<p class="error-box" role="alert">{form.plexSettingsError}</p>{/if}
						{#if form?.plexSettingsSaved}<p class="ok-box" role="status">{form.plexSettingsSaved}</p>{/if}
						<button class="btn btn-primary">Save Plex settings</button>
					</form>
					{#if form?.plexSaved}<p class="ok-box" role="status">{form.plexSaved}</p>{/if}

					<div class="space-y-3 border-t border-border pt-4">
						{#if plex.webhookUrl}
							<div>
								<label class="label" for="plexUrl">Your webhook address</label>
								<div class="flex flex-wrap gap-2">
									<input
										class="input min-w-0 flex-1 font-mono text-xs"
										id="plexUrl"
										readonly
										value={plex.webhookUrl}
										bind:this={urlInput}
										onfocus={(e) => e.currentTarget.select()}
									/>
									<button type="button" class="btn" onclick={copyUrl}>
										<Icon name={copied ? 'check' : 'link'} size={16} />
										{copied ? 'Copied' : 'Copy'}
									</button>
								</div>
								<p class="mt-1 text-xs text-muted">
									Anyone with this address can send plays to your account, so keep it private.
								</p>
							</div>
							<div class="flex flex-wrap gap-2">
								<form method="POST" action="?/plexRegenerate" use:enhance={plexAction}>
									<button class="btn"><Icon name="refresh" size={16} /> Make a new address</button>
								</form>
								<form method="POST" action="?/plexOff" use:enhance={plexAction}>
									<button class="btn btn-ghost text-danger">Turn off</button>
								</form>
							</div>
						{:else}
							<p class="text-sm text-muted">
								Not on. Turn it on to get an address to paste into Plex. Skip this if someone else in the
								household already did it.
							</p>
							<form method="POST" action="?/plexOn" use:enhance={plexAction}>
								<button class="btn"><Icon name="play" size={16} /> Turn on my webhook</button>
							</form>
						{/if}
					</div>

					<div class="border-t border-border pt-4">
						<h4 class="mb-2 text-sm font-semibold">Recent from Plex</h4>
						{#if plex.events.length}
							<ul class="divide-y divide-border text-sm">
								{#each plex.events as e (e.id)}
									<li class="py-2">
										<p class="flex flex-wrap justify-between gap-x-3">
											<span class="min-w-0 truncate font-medium">{e.title ?? 'Untitled'}</span>
											<span class="shrink-0 text-xs text-muted">{eventTime(e.at)}</span>
										</p>
										<p class="text-muted">
											{e.result}
											<span class="text-xs">{' · ' + e.event + (e.plexUser ? ' · ' + e.plexUser : '')}</span>
										</p>
									</li>
								{/each}
							</ul>
						{:else}
							<p class="text-sm text-muted">
								Nothing here yet. Play something on Plex; if it doesn't show up, check the address in Plex's
								webhook settings.
							</p>
						{/if}
					</div>
				</div>
			</details>
		</div>
	</div>

	<div class="space-y-3">
		<h2 class="section-title px-1">Your data</h2>
		<div class="card divide-y divide-border">
			<section class="p-4 sm:p-5">
				<h3 class="font-display mb-1 font-bold">Import and export</h3>
				<p class="mb-4 text-sm text-muted">
					Bring in your history from another app, or download everything you've tracked.
				</p>
				<div class="flex flex-wrap gap-2">
					<a class="btn" href="/settings/import"><Icon name="upload" size={16} /> Import from another app</a>
					<a class="btn" href="/settings/export" data-sveltekit-reload
						><Icon name="download" size={16} /> Export as JSON</a
					>
				</div>
				<p class="mt-2 text-xs text-muted">
					Imports work with Yamtrack, Letterboxd, Trakt, Goodreads and Netflix.
				</p>
				{#if ownLists.length}
					<div class="mt-4">
						<p class="mb-2 text-sm text-muted">
							Or paste or upload a spreadsheet (like a table of whiskeys or movies) into a list:
						</p>
						<div class="flex flex-wrap gap-2">
							{#each ownLists as c (c.id)}
								<a class="chip gap-2 pl-1.5" href="/c/{c.slug}/import">
									<span
										class="cat-fill flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
										style={categoryVars(c.color)}><ListIcon icon={c.icon} size={14} /></span
									>{c.name}</a
								>
							{/each}
						</div>
					</div>
				{/if}
			</section>

			{#if data.user.isAdmin}
				<details class="group" bind:open={backupsOpen}>
					{@render summaryRow('Backups', backupSummary)}
					<div class="border-t border-border p-4 sm:p-5">
						<p class="mb-3 text-sm text-muted">A snapshot of the database is saved every night.</p>
						<details class="mb-3 text-sm text-muted">
							<summary class="cursor-pointer">For the person who runs the server</summary>
							<p class="mt-1">
								Snapshots are saved to <code class="text-xs">{data.dataDir}/backups</code>. Back up the whole
								data folder (database and photos), for example with Hyper Backup on a NAS.
							</p>
						</details>
						{#if data.backups.length}
							<ul class="text-sm">
								{#each data.backups.slice(0, 3) as b (b.name)}
									{@render backupRow(b)}
								{/each}
							</ul>
							{#if data.backups.length > 3}
								<details class="mt-1">
									<summary class="cursor-pointer text-sm underline">Show all ({data.backups.length})</summary>
									<ul class="text-sm">
										{#each data.backups.slice(3) as b (b.name)}
											{@render backupRow(b)}
										{/each}
									</ul>
								</details>
							{/if}
						{:else}
							<p class="text-sm text-muted">
								Nothing here yet. The first snapshot is taken shortly after startup.
							</p>
						{/if}
					</div>
				</details>
			{/if}
		</div>
	</div>

	<InstallApp />

	<p class="text-center text-xs text-muted">The Whatever Tracker v{data.version}</p>
</div>
