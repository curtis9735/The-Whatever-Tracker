<script lang="ts">
	import { enhance } from '$app/forms';
	import Icon from '$lib/components/Icon.svelte';
	import InstallApp from '$lib/components/InstallApp.svelte';
	import IntegrationRow from '$lib/components/IntegrationRow.svelte';
	import { clearCatalog, storageAvailable } from '$lib/offline/store';

	let { data, form } = $props();
	// Spreadsheets only go into the user's own lists (not ones shared with them)
	const ownLists = $derived(data.categories.filter((c) => c.access === 'owner'));

	const lastfm = $derived(data.lastfm.account);

	/** "12 min ago", "3 h ago", "2 d ago" */
	function ago(ms: number) {
		const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
		if (min < 1) return 'just now';
		if (min < 60) return `${min} min ago`;
		if (min < 60 * 24) return `${Math.round(min / 60)} h ago`;
		return `${Math.round(min / 1440)} d ago`;
	}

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
		return async ({ update }) => {
			copied = false;
			await update({ reset: false });
		};
	};
	/** "5 min ago", or the date once it is old */
	const eventTime = (ms: number) =>
		Date.now() - ms < 2 * 86_400_000
			? ago(ms)
			: new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });

	function size(n: number) {
		return n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`;
	}
</script>

<svelte:head><title>Settings · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-3xl space-y-6">
	<h1 class="text-2xl font-semibold tracking-tight">Settings</h1>

	<!-- Phones only: the desktop sidebar has both links -->
	<div class="grid grid-cols-2 gap-3 md:hidden">
		<a href="/calendar" class="card flex items-center gap-3 border-accent/30 p-3">
			<span class="bg-accent-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-accent"
				><Icon name="calendar" size={18} /></span
			>
			<span class="min-w-0">
				<span class="block text-sm font-medium">Calendar</span>
				<span class="block text-xs text-muted">Upcoming releases</span>
			</span>
		</a>
		<a href="/year/{data.review.year}" class="card flex items-center gap-3 border-accent/30 p-3">
			<span class="bg-accent-soft flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-accent"
				><Icon name="sparkles" size={18} /></span
			>
			<span class="min-w-0">
				<span class="block text-sm font-medium">Year in review</span>
				<span class="block text-xs text-muted"
					>{data.review.year + (data.review.finished ? ' in review' : ' so far')}</span
				>
			</span>
		</a>
	</div>

	<section class="card space-y-4 p-4 sm:p-5">
		<h2 class="font-semibold">Profile</h2>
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
			<button class="btn">Save</button>
		</form>
		{#if form?.profileMessage}<p class="error-box">{form.profileMessage}</p>{/if}
		{#if form?.profileSaved}<p class="ok-box">Saved.</p>{/if}

		<form
			method="POST"
			action="?/password"
			use:enhance
			class="grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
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
		{#if form?.passwordMessage}<p class="error-box">{form.passwordMessage}</p>{/if}
		{#if form?.passwordSaved}<p class="ok-box">Password changed. Other devices were signed out.</p>{/if}

		<div class="flex flex-wrap gap-2 border-t border-border pt-4">
			{#if data.user.isAdmin}
				<a class="btn" href="/admin/users"><Icon name="shield" size={16} /> Household accounts</a>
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

	<section id="integrations" class="card scroll-mt-20 p-4 sm:p-5">
		<h2 class="mb-1 font-semibold">Online lookups</h2>
		<p class="mb-2 text-sm text-muted">
			Sources without a key are skipped by search.
			{#if data.user.isAdmin}
				Keys you save here take priority over the ones in the Portainer stack. They're stored in the app's
				database on your NAS (and its backups), and are never shown in full again.
			{:else}
				Only an admin can change keys.
			{/if}
		</p>
		<ul class="divide-y divide-border">
			{#each data.integrations as i (i.id)}
				<IntegrationRow
					integration={i}
					isAdmin={data.user.isAdmin}
					result={form && 'integration' in form && form.integration === i.id ? form : null}
				/>
			{/each}
		</ul>
	</section>

	<section class="card p-4 sm:p-5">
		<h2 class="mb-1 font-semibold">Your last.fm</h2>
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
			<a class="btn" href="/settings/lastfm"><Icon name="music" size={16} /> Manage</a>
		{:else if data.lastfm.ready}
			<p class="mb-3 text-sm text-muted">
				Bring in everything you've listened to on last.fm: every album becomes part of a list, each listening
				day a log in your Journal.
			</p>
			<a class="btn" href="/settings/lastfm"><Icon name="music" size={16} /> Connect last.fm</a>
		{:else}
			<p class="text-sm text-muted">
				Bring in everything you've listened to on last.fm. An admin needs to add a last.fm API key first.
				{#if data.user.isAdmin}
					<a class="text-accent underline" href="#integrations">Add it under Online lookups.</a>
				{/if}
			</p>
		{/if}
	</section>

	<section class="card space-y-4 p-4 sm:p-5">
		<div>
			<h2 class="mb-1 font-semibold">Your Plex</h2>
			<p class="text-sm text-muted">
				Check in to what you play on Plex automatically: it shows as Watching now, pauses when you pause, and
				is marked watched when Plex says you've watched it. Plex only sends this with a Plex Pass, and only
				one person in the household needs to paste an address into Plex (plex.tv → Settings → Webhooks).
				Everyone else sets their Plex username and picks that person's address below.
			</p>
			{#if !plex.tmdbReady}
				<p class="mt-2 text-sm text-muted">
					TMDB isn't set up yet, so titles can't be matched. An admin needs to add a TMDB key.
					{#if data.user.isAdmin}
						<a class="text-accent underline" href="#integrations">Add it under Online lookups.</a>
					{/if}
				</p>
			{/if}
		</div>

		<form
			method="POST"
			action="?/plexUsername"
			use:enhance={plexAction}
			class="flex flex-wrap items-end gap-2"
		>
			<div class="min-w-0 flex-1">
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
			</div>
			<button class="btn">Save</button>
		</form>
		<p class="-mt-2 text-xs text-muted">
			Plays by this Plex account become your check-ins. Leave it blank to take everything that arrives at your
			own address.
		</p>

		<form method="POST" action="?/plexVia" use:enhance={plexAction} class="flex flex-wrap items-end gap-2">
			<div class="min-w-0 flex-1">
				<label class="label" for="plexVia">Plays come in through</label>
				<select class="input" id="plexVia" name="via">
					<option value="" selected={plex.viaUserId === null}>My own webhook</option>
					{#each plex.viaOptions as o (o.id)}
						<option value={o.id} selected={plex.viaUserId === o.id}>{o.name}'s webhook</option>
					{/each}
				</select>
			</div>
			<button class="btn">Save</button>
		</form>
		<p class="-mt-2 text-xs text-muted">
			If someone else in the household pasted their address into Plex, pick them here so your plays go to you.
			Plays are only matched to your Plex username at the address you choose.
		</p>
		{#if form?.plexError}<p class="error-box">{form.plexError}</p>{/if}
		{#if form?.plexSaved}<p class="ok-box">{form.plexSaved}</p>{/if}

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
						Anyone with this address can send check-ins to your account, so keep it private.
					</p>
				</div>
				<div class="flex flex-wrap gap-2">
					<form method="POST" action="?/plexRegenerate" use:enhance={plexAction}>
						<button class="btn"><Icon name="refresh" size={16} /> Make a new address</button>
					</form>
					<form method="POST" action="?/plexOff" use:enhance={plexAction}>
						<button class="btn">Turn off</button>
					</form>
				</div>
			{:else}
				<p class="text-sm text-muted">
					Not on. Turn it on to get an address to paste into Plex. Skip this if someone else in the household
					already did it.
				</p>
				<form method="POST" action="?/plexOn" use:enhance={plexAction}>
					<button class="btn"><Icon name="play" size={16} /> Turn on my webhook</button>
				</form>
			{/if}
		</div>

		<div class="border-t border-border pt-4">
			<h3 class="mb-2 text-sm font-medium">Recent from Plex</h3>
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
					Nothing yet. Play something on Plex; if it doesn't show up here, check the address in Plex's webhook
					settings.
				</p>
			{/if}
		</div>
	</section>

	<InstallApp />

	<section class="card p-4 sm:p-5">
		<h2 class="mb-1 font-semibold">Import and export</h2>
		<p class="mb-4 text-sm text-muted">
			Bring in your history from Yamtrack, Letterboxd or Trakt, or download everything you've tracked.
		</p>
		<div class="flex flex-wrap gap-2">
			<a class="btn" href="/settings/import"
				><Icon name="upload" size={16} /> Import from Yamtrack, Letterboxd, Trakt or Goodreads</a
			>
			<a class="btn" href="/settings/export" data-sveltekit-reload
				><Icon name="download" size={16} /> Export as JSON</a
			>
		</div>
		{#if ownLists.length}
			<div class="mt-4">
				<p class="mb-2 text-sm text-muted">
					Or paste or upload a spreadsheet (like a table of whiskeys or movies) into a list:
				</p>
				<div class="flex flex-wrap gap-2">
					{#each ownLists as c (c.id)}
						<a class="chip" href="/c/{c.slug}/import"><span>{c.icon}</span>{c.name}</a>
					{/each}
				</div>
			</div>
		{/if}
	</section>

	{#if data.user.isAdmin}
		<section class="card p-4 sm:p-5">
			<h2 class="mb-1 font-semibold">Backups</h2>
			<p class="mb-3 text-sm text-muted">
				A snapshot of the database is saved every night to <code class="text-xs">{data.dataDir}/backups</code
				>. Back up the whole data folder (database + photos) with Hyper Backup.
			</p>
			{#if data.backups.length}
				<ul class="text-sm">
					{#each data.backups as b (b.name)}
						<li class="flex justify-between py-1">
							<span class="font-mono text-xs">{b.name}</span><span class="text-muted">{size(b.size)}</span>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="text-sm text-muted">The first snapshot is taken shortly after startup.</p>
			{/if}
		</section>
	{/if}

	<p class="text-center text-xs text-muted">The Whatever Tracker v{data.version}</p>
</div>
