<script lang="ts">
	import BackLink from '$lib/components/BackLink.svelte';
	import { tick } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { ownersProgressFields, PROGRESS_KEYS, type TrackerView } from '$lib/episodes';
	import { formatWeekdayDate } from '$lib/dates';
	import { formatFieldValue } from '$lib/fields';
	import { imageSrc } from '$lib/images';
	import { categoryColor, lookupKinds, PROVIDER_LABELS } from '$lib/kinds';
	import Icon from '$lib/components/Icon.svelte';
	import EpisodeTracker from '$lib/components/EpisodeTracker.svelte';
	import AlbumTracks from '$lib/components/AlbumTracks.svelte';
	import WatchCard from '$lib/components/WatchCard.svelte';
	import { watchKindOf } from '$lib/watching';
	import { offlineUi } from '$lib/offline/runtime.svelte';
	import AddLogPanel from './AddLogPanel.svelte';
	import ComparisonCard from './ComparisonCard.svelte';
	import ItemDescription from './ItemDescription.svelte';
	import ItemFooter from './ItemFooter.svelte';
	import ItemGallery from './ItemGallery.svelte';
	import ItemHeader from './ItemHeader.svelte';
	import ItemHistory from './ItemHistory.svelte';
	import LinkMatchPanel from './LinkMatchPanel.svelte';
	import PlayRecord from './PlayRecord.svelte';
	import SameNight from '$lib/components/SameNight.svelte';
	import { buildPeople, ratingGap, type ItemMeta } from './item-page';

	let { data, form } = $props();

	const item = $derived(data.item);
	const cat = $derived(data.category);
	const meta = $derived((item.metadata ?? null) as ItemMeta);
	// Shared lists: anyone with access keeps their own status, logs (and the rating they average to) and episodes;
	// changing the item itself (details, photos, links) takes edit access
	const canEdit = $derived(item.access !== 'view');
	const shared = $derived(cat.access !== 'owner' || cat.sharedWith > 0);
	const shareHint = $derived(
		cat.access !== 'owner'
			? `${cat.ownerName}'s list · ${cat.access === 'edit' ? 'you can edit' : 'view only'}`
			: cat.sharedWith > 0
				? `Shared with ${cat.sharedWith} ${cat.sharedWith === 1 ? 'person' : 'people'}`
				: null
	);
	const coverSrc = $derived(imageSrc(data.cover, 'full'));
	const filledFields = $derived(
		data.itemFields.filter((f) => {
			// Shows linked to TMDB: the episode tracker shows progress; a saved current season/episode is the owner's
			const ownersProgress = cat.access !== 'owner' && ownersProgressFields(item, cat.providerKinds);
			if ((data.tracked || ownersProgress) && PROGRESS_KEYS.includes(f.key)) return false;
			const v = item.custom[f.key];
			return v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
		})
	);
	// Movies: "Check in" (Watching now), or the viewer's check-in for it. Shows have theirs in the episode tracker.
	const isMovie = $derived(watchKindOf(item) === 'movie');
	const liveHere = $derived(data.watching.live?.itemId === item.id ? data.watching.live : null);
	const finishedHere = $derived(data.watching.finished?.itemId === item.id ? data.watching.finished : null);
	// The description is still the source's own text (not one written by hand)
	const descriptionFromSource = $derived(
		!!item.provider &&
			!!PROVIDER_LABELS[item.provider] &&
			(!item.description ||
				meta?.providerDescription === undefined ||
				meta.providerDescription === item.description)
	);

	// Going straight to another item (e.g. from search) starts with its log form closed: these reset
	// whenever the item id changes, and stay assignable (AddLogPanel binds to them)
	// (keyed on the id alone: a $derived only notifies when its value changes, so refreshing the same
	// item's data, e.g. after a status change, leaves an open form alone)
	const itemId = $derived(data.item.id);
	let logOpen = $derived.by(() => {
		void itemId;
		return false;
	});
	let logFormKey = $state(0);

	// Episodes (shows linked to TMDB) are streamed in, so the page never waits for TMDB
	let tracker = $state<{ itemId: number; view: TrackerView } | null>(null);
	$effect(() => {
		const p = data.tracker;
		const id = data.item.id;
		if (!p) return;
		let live = true;
		p.then((view) => {
			if (live) tracker = { itemId: id, view };
		});
		return () => {
			live = false;
		};
	});
	const trackerView = $derived(tracker?.itemId === item.id ? tracker.view : null);
	const trackerSeasons = $derived(trackerView?.ok ? trackerView.seasons : []);
	/** Bumped after every episode change, so open seasons fetch their episodes again */
	let episodesVersion = $state(0);
	const statusGroup = $derived(cat.statuses.find((s) => s.key === item.status)?.group);
	let logSeason = $derived.by((): number | null => {
		void itemId;
		return null;
	});
	let logEpisode = $derived.by((): number | null => {
		void itemId;
		return null;
	});

	/** Opens "Add log", for an episode or (shows) the next one */
	async function openLog(pick?: { season: number; episode: number }) {
		const next = trackerView?.ok ? trackerView.next : null;
		logSeason = pick?.season ?? next?.season ?? null;
		logEpisode = pick?.episode ?? next?.episode ?? null;
		if (logOpen && pick) logFormKey++;
		logOpen = true;
		if (pick) {
			await tick();
			document.getElementById('add-log')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
		}
	}

	/** From the comparison card: the log form, where a rating is given */
	async function rateIt() {
		await openLog();
		await tick();
		document.getElementById('add-log')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	/** A show that was just saved, here or on the way here: offers who else played that night */
	let savedShow = $derived.by((): number | null => {
		void itemId;
		return Number(page.url.searchParams.get('saved')) || null;
	});
	$effect(() => {
		if (form && 'logId' in form && form.logId) savedShow = form.logId;
	});

	let showGallery = $state(false);
	let lightbox = $state<string | null>(null);

	// Shared lists: the comparison card has one column per person
	const people = $derived(buildPeople(item, data.logs.length, data.members));
	const gap = $derived(ratingGap(people));

	// Items added by hand in a list with a metadata source can be matched afterwards
	const matchKinds = $derived(data.searchKinds.filter((k) => lookupKinds(cat.providerKinds).includes(k)));
	const canLink = $derived(
		matchKinds.length > 0 &&
			!(item.provider && data.searchKinds.some((k) => k.startsWith(`${item.provider}:`)))
	);
	const linkSources = $derived(
		[...new Set(matchKinds.map((k) => PROVIDER_LABELS[k.split(':')[0]]))].join(' or ')
	);
</script>

<svelte:head><title>{item.title} · The Whatever Tracker</title></svelte:head>

<div class="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
	<BackLink href="/c/{cat.slug}"
		>{cat.icon}
		{cat.name}</BackLink
	>
	{#if shareHint}
		<span class="inline-flex items-center gap-1 text-xs text-muted">
			<Icon name="user" size={12} />
			{shareHint}
		</span>
	{/if}
</div>

{#if data.warn}<p class="error-box mb-4" role="alert">{data.warn}</p>{/if}
{#if data.merged}<p class="ok-box mb-4" role="status">{data.merged}</p>{/if}
{#if form?.message}<p class="error-box mb-4" role="alert">{form.message}</p>{/if}
{#if !offlineUi.online}
	<p class="mb-4 rounded-xl bg-accent-soft px-3 py-2 text-sm text-accent" role="status">
		<span class="font-semibold">You're offline.</span> You can still add a log: it is saved on this phone and sent
		later.
	</p>
{/if}

<div class="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,280px)_minmax(0,1fr)] lg:gap-10">
	<!-- Cover (a compact poster on phones so the title stays above the fold) -->
	<div class="mx-auto w-40 sm:w-52 md:w-full">
		<button
			type="button"
			class="flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-2xl bg-surface-2 text-6xl"
			style="--cat: {categoryColor(cat.color)}"
			onclick={() => coverSrc && (lightbox = coverSrc)}
			aria-label="View cover"
		>
			{#if coverSrc}
				<img src={coverSrc} alt="" class="h-full w-full object-cover" />
			{:else}
				<span aria-hidden="true">{cat.icon}</span>
			{/if}
		</button>
		<button type="button" class="btn btn-sm mt-2 w-full" onclick={() => (showGallery = !showGallery)}>
			<Icon name="image" size={16} /> Photos ({data.images.length})
		</button>
	</div>

	<!-- Main -->
	<div class="min-w-0">
		<ItemHeader {data} {meta} {shared} {canEdit} showCheckIn={isMovie && !liveHere} />

		{#if shared}
			<ComparisonCard
				{people}
				{gap}
				statuses={cat.statuses}
				members={data.members}
				tracked={data.tracked}
				serverNow={data.watching.now}
				onrate={rateIt}
			/>
		{/if}

		{#if data.listening}
			<p class="mt-3 text-sm">
				<span aria-hidden="true">🎧</span>
				{'Your plays: ' + data.listening.plays.toLocaleString()}
				{#if data.listening.lastPlayed}
					<span class="text-muted"
						>{' · last played ' + formatWeekdayDate(data.listening.lastPlayed, { year: 'auto' })}</span
					>
				{/if}
			</p>
		{/if}

		{#if isMovie && (liveHere || finishedHere)}
			<div class="mt-4">
				<WatchCard live={liveHere} finished={finishedHere} serverNow={data.watching.now} />
			</div>
		{/if}

		{#if data.tracked}
			<!-- Keyed: another show starts with its own open seasons and messages -->
			{#key item.id}
				<EpisodeTracker
					itemId={item.id}
					tracker={trackerView}
					today={data.today}
					{statusGroup}
					version={episodesVersion}
					watching={data.watching}
					onchanged={() => episodesVersion++}
					onlog={(season, episode) => openLog({ season, episode })}
				/>
			{/key}
		{/if}

		{#if data.tags.length}
			<div class="mt-4 flex flex-wrap gap-1.5">
				{#each data.tags as t (t)}
					<a class="badge hover:text-fg" href="/c/{cat.slug}?tag={encodeURIComponent(t)}">#{t}</a>
				{/each}
			</div>
		{/if}

		{#if filledFields.length}
			<dl class="mt-5 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
				{#each filledFields as f (f.key)}
					<div class={f.type === 'longtext' ? 'col-span-2 sm:col-span-3' : ''}>
						<dt class="text-xs text-muted">{f.label}</dt>
						<dd class="text-sm break-words whitespace-pre-line">
							{#if f.type === 'url'}
								<a
									class="text-accent underline"
									href={String(item.custom[f.key])}
									target="_blank"
									rel="noopener noreferrer"
								>
									{String(item.custom[f.key]).replace(/^https?:\/\//, '')}
								</a>
							{:else}
								{formatFieldValue(f, item.custom[f.key])}
							{/if}
						</dd>
					</div>
				{/each}
			</dl>
		{/if}

		{#if canLink && canEdit}
			<!-- Keyed here and below: another item starts with its own lookup, photos and log -->
			{#key item.id}
				<LinkMatchPanel {matchKinds} {linkSources} title={data.item.title} {form} />
			{/key}
		{/if}

		{#if data.tracks && (data.tracks.tracks.length || data.tracks.also.length)}
			<AlbumTracks tracks={data.tracks} />
		{/if}

		{#if item.description || meta?.facts?.length}
			<ItemDescription {item} {meta} {descriptionFromSource} hasLogs={data.logs.length > 0} {canEdit} />
		{/if}

		{#if !item.description && !meta?.facts?.length && canEdit}
			<p class="mt-5 text-sm">
				<a class="text-accent underline" href="/items/{item.id}/edit#description">Add a description</a>
			</p>
		{/if}

		{#if showGallery}
			{#key item.id}
				<ItemGallery
					images={data.images}
					cover={data.cover}
					{canEdit}
					{form}
					onopen={(src) => (lightbox = src)}
				/>
			{/key}
		{/if}

		<!-- Logs -->
		<section class="mt-8">
			<PlayRecord plays={data.plays} meId={data.meId} />
			<div class="mb-3 flex items-center justify-between gap-2">
				<h2 class="text-lg font-semibold">History</h2>
				<div class="flex gap-2">
					{#if data.boardGame}
						<a class="btn btn-sm min-h-11" href="/items/{item.id}/play">
							<Icon name="play" size={16} /> Play
						</a>
					{/if}
					<button
						class="btn btn-primary btn-sm {data.boardGame ? 'min-h-11' : ''}"
						onclick={() => (logOpen ? (logOpen = false) : openLog())}
						aria-expanded={logOpen}
					>
						<Icon name="plus" size={16} /> Add log
					</button>
				</div>
			</div>

			{#key item.id}
				<AddLogPanel
					{data}
					{form}
					{trackerSeasons}
					bind:open={logOpen}
					bind:formKey={logFormKey}
					bind:season={logSeason}
					bind:episode={logEpisode}
					onsaved={() => episodesVersion++}
				/>
			{/key}

			{#if data.canSetlist && savedShow}
				<div class="mb-5 empty:hidden">
					{#key savedShow}<SameNight logId={savedShow} auto onadded={() => invalidateAll()} />{/key}
				</div>
			{/if}

			<ItemHistory {data} {shared} onopenimage={(src) => (lightbox = src)} />
		</section>

		{#if cat.access === 'owner' || canEdit}
			<ItemFooter {data} />
		{/if}
	</div>
</div>

{#if lightbox}
	<button
		type="button"
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
		onclick={() => (lightbox = null)}
		aria-label="Close photo"
	>
		<img src={lightbox} alt="" class="max-h-full max-w-full rounded-lg object-contain" />
	</button>
{/if}
