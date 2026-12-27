<script lang="ts">
	import CheckInButton from '$lib/components/CheckInButton.svelte';
	import { tick } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { ownersProgressFields, PROGRESS_KEYS, type TrackerView } from '$lib/episodes';
	import { formatWeekdayDate } from '$lib/dates';
	import { formatFieldValue } from '$lib/fields';
	import { imageSrc } from '$lib/images';
	import { categoryVars, lookupKinds, PROVIDER_LABELS } from '$lib/kinds';
	import Icon from '$lib/components/Icon.svelte';
	import EpisodeTracker from '$lib/components/EpisodeTracker.svelte';
	import AlbumTracks from '$lib/components/AlbumTracks.svelte';
	import WatchCard from '$lib/components/WatchCard.svelte';
	import { runtimeFromFacts, watchKindOf } from '$lib/watching';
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
	import {
		buildEntries,
		buildHistoryChips,
		buildPeople,
		mergePlays,
		ratingGap,
		resolveHistoryFilter,
		type ItemMeta
	} from './item-page';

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

	/** The log form, brought into view: from "Add log", and from the comparison card to give a rating */
	async function showLog() {
		await openLog();
		await tick();
		document.getElementById('add-log')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	// How many dates the history below lists, under whichever filter it has
	const played = $derived(
		new Set(data.plays.flatMap((p) => p.players.flatMap((x) => (x.userId === null ? [] : [x.userId]))))
	);
	const historyFilter = $derived(
		resolveHistoryFilter(
			buildHistoryChips(data.members, played),
			page.url.searchParams.get('history') ?? 'everyone'
		)
	);
	const times = $derived(
		mergePlays(
			buildEntries(data.logs, data.members, shared, historyFilter),
			data.plays,
			historyFilter,
			data.meId
		).length
	);

	const actionButton = 'btn h-12 w-full rounded-2xl text-base font-semibold';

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

<div style={categoryVars(cat.color)}>
	<ItemHeader
		{data}
		{shared}
		{shareHint}
		{canEdit}
		{coverSrc}
		oncover={() => coverSrc && (lightbox = coverSrc)}
		photosOpen={showGallery}
		onphotos={() => (showGallery = !showGallery)}
	/>

	<div class="mx-auto mt-4 max-w-3xl space-y-4">
		<!-- Two to a row; a check-in's question (CheckInButton) takes a whole row of its own -->
		<div
			class="flex flex-wrap gap-2.5 [&>a]:flex-1 [&>a]:basis-[calc(50%-0.625rem)] [&>button]:flex-1 [&>button]:basis-[calc(50%-0.625rem)] [&>form]:min-w-0 [&>form]:flex-1 [&>form]:basis-[calc(50%-0.625rem)]"
		>
			<button
				type="button"
				class="btn btn-primary h-13 rounded-2xl text-base font-semibold"
				onclick={() => (logOpen ? (logOpen = false) : showLog())}
				aria-expanded={logOpen}
			>
				Add log
			</button>
			{#if cat.statuses.length}
				<form method="POST" action="?/status" use:enhance class="relative">
					<select
						name="status"
						class="h-13 w-full cursor-pointer appearance-none truncate rounded-2xl bg-surface px-9 text-center text-base font-semibold text-fg [text-align-last:center] hover:bg-surface-2"
						aria-label="Status"
						onchange={(e) => (e.currentTarget as HTMLSelectElement).form?.requestSubmit()}
					>
						{#each cat.statuses as s (s.key)}<option value={s.key} selected={item.status === s.key}
								>{s.label}</option
							>{/each}
						{#if !item.status}<option value="" selected disabled>No status</option>{/if}
					</select>
					<Icon
						name="chevron-down"
						size={18}
						class="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2"
					/>
				</form>
			{/if}
			{#if isMovie && !liveHere}
				<!-- Keyed: another film doesn't inherit this one's "you're watching something else" question -->
				{#key item.id}
					<CheckInButton itemId={item.id} minutes={runtimeFromFacts(meta?.facts)} cls={actionButton} />
				{/key}
			{/if}
			{#if data.boardGame}
				<a class={actionButton} href="/items/{item.id}/play">
					<Icon name="play" size={16} /> Play
				</a>
			{/if}
		</div>

		{#if data.warn}<p class="error-box" role="alert">{data.warn}</p>{/if}
		{#if data.merged}<p class="ok-box" role="status">{data.merged}</p>{/if}
		{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}
		{#if !offlineUi.online}
			<p class="rounded-2xl bg-surface-2 px-4 py-3 text-sm text-fg" role="status">
				<span class="font-semibold">You're offline.</span> You can still add a log: it is saved on this phone and
				sent later.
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

		<div class="empty:hidden">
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
		</div>

		{#if data.canSetlist && savedShow}
			<div class="empty:hidden">
				{#key savedShow}<SameNight logId={savedShow} auto onadded={() => invalidateAll()} />{/key}
			</div>
		{/if}

		{#if isMovie && (liveHere || finishedHere)}
			<WatchCard live={liveHere} finished={finishedHere} serverNow={data.watching.now} />
		{/if}

		{#if shared}
			<ComparisonCard
				{people}
				{gap}
				statuses={cat.statuses}
				members={data.members}
				tracked={data.tracked}
				serverNow={data.watching.now}
				onrate={showLog}
			/>
		{/if}

		{#if data.listening}
			<p class="flex items-start gap-2 text-sm">
				<Icon name="music" size={16} class="mt-0.5 shrink-0 text-muted" />
				<span>
					{'Your plays: ' + data.listening.plays.toLocaleString()}
					{#if data.listening.lastPlayed}
						<span class="text-muted"
							>{' · last played ' + formatWeekdayDate(data.listening.lastPlayed, { year: 'auto' })}</span
						>
					{/if}
				</span>
			</p>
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

		{#if canLink && canEdit}
			<!-- Keyed here and above: another item starts with its own lookup, photos and log -->
			{#key item.id}
				<LinkMatchPanel {matchKinds} {linkSources} title={data.item.title} {form} />
			{/key}
		{/if}

		<!-- Logs -->
		<div class="empty:hidden">
			<PlayRecord plays={data.plays} meId={data.meId} />
		</div>
		<!-- One panel with the history's own: its chips and messages get the panel's padding -->
		<section
			class="card overflow-hidden [&>div+div]:mt-3 [&>div+div]:px-4 [&>p]:px-4 [&>p]:py-3"
			aria-labelledby="dates-logged"
		>
			<div class="flex items-baseline justify-between gap-3 border-b-2 border-bg px-4 pt-4 pb-3">
				<h2 id="dates-logged" class="font-display text-xl font-bold">Dates logged</h2>
				{#if times}<span class="text-sm text-muted">{times} {times === 1 ? 'time' : 'times'}</span>{/if}
			</div>
			<ItemHistory {data} {shared} onopenimage={(src) => (lightbox = src)} />
		</section>

		{#if data.tags.length}
			<div class="flex flex-wrap gap-2">
				{#each data.tags as t (t)}
					<a
						class="inline-flex min-h-9 max-w-full items-center rounded-[14px] bg-surface px-3 text-sm font-medium break-all hover:bg-surface-2"
						href="/c/{cat.slug}?tag={encodeURIComponent(t)}">#{t}</a
					>
				{/each}
			</div>
		{/if}

		{#if filledFields.length}
			<dl class="grid grid-cols-2 gap-x-4 gap-y-3 rounded-[18px] bg-surface p-4 sm:grid-cols-3">
				{#each filledFields as f (f.key)}
					<div class="min-w-0 {f.type === 'longtext' ? 'col-span-2 sm:col-span-3' : ''}">
						<dt class="text-xs text-muted">{f.label}</dt>
						<dd class="text-base font-medium break-words whitespace-pre-line">
							{#if f.type === 'url'}
								<a
									class="underline"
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

		{#if data.tracks && (data.tracks.tracks.length || data.tracks.also.length)}
			<AlbumTracks tracks={data.tracks} />
		{/if}

		{#if item.description || meta?.facts?.length}
			<ItemDescription {item} {meta} {descriptionFromSource} hasLogs={data.logs.length > 0} {canEdit} />
		{/if}

		{#if !item.description && !meta?.facts?.length && canEdit}
			<p class="text-sm">
				<a class="inline-flex min-h-9 items-center underline" href="/items/{item.id}/edit#description"
					>Add a description</a
				>
			</p>
		{/if}

		{#if cat.access === 'owner' || canEdit}
			<ItemFooter {data} />
		{/if}
	</div>
</div>

{#if lightbox}
	<button
		type="button"
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 pt-[calc(1rem+env(safe-area-inset-top))]"
		onclick={() => (lightbox = null)}
		aria-label="Close photo"
	>
		<img src={lightbox} alt="" class="max-h-full max-w-full rounded-2xl object-contain" />
		<span
			class="absolute top-[calc(0.75rem+env(safe-area-inset-top))] right-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-black/60 text-white"
		>
			<Icon name="x" size={22} />
		</span>
	</button>
{/if}
