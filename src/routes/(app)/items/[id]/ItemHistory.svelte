<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { formatDate } from '$lib/dates';
	import { logEpisodeLabel } from '$lib/episodes';
	import { formatFieldValue } from '$lib/fields';
	import { imageSrc } from '$lib/images';
	import { setlistSections } from '$lib/setlists';
	import type { SetlistEvent } from '$lib/types';
	import Icon from '$lib/components/Icon.svelte';
	import LogTracks from '$lib/components/LogTracks.svelte';
	import Rating from '$lib/components/Rating.svelte';
	import SameNight from '$lib/components/SameNight.svelte';
	import PlayCard from './PlayCard.svelte';
	import {
		buildEntries,
		buildHistoryChips,
		cappedHints,
		mergePlays,
		resolveHistoryFilter
	} from './item-page';
	import type { PageData } from './$types';

	let {
		data,
		shared,
		onopenimage
	}: { data: PageData; shared: boolean; onopenimage: (src: string | null) => void } = $props();

	const item = $derived(data.item);

	/** History filter, kept in the URL: everyone | me | <userId> */
	const played = $derived(
		new Set(data.plays.flatMap((p) => p.players.flatMap((x) => (x.userId === null ? [] : [x.userId]))))
	);
	const historyChips = $derived(buildHistoryChips(data.members, played));
	const othersHaveLogs = $derived(data.members.some((m) => m.logs.length > 0 || played.has(m.userId)));
	const historyParam = $derived(page.url.searchParams.get('history') ?? 'everyone');
	const historyFilter = $derived(resolveHistoryFilter(historyChips, historyParam));
	function setHistory(key: string) {
		const url = new URL(page.url);
		url.searchParams.set('history', key);
		void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
	}
	const entries = $derived(
		mergePlays(
			buildEntries(data.logs, data.members, shared, historyFilter),
			data.plays,
			historyFilter,
			data.meId
		)
	);
	const hints = $derived(cappedHints(data.members, historyFilter));
</script>

{#if shared && othersHaveLogs}
	<div class="mb-3 flex flex-wrap gap-2" role="group" aria-label="Whose logs">
		{#each historyChips as c (c.key)}
			<button
				type="button"
				class="chip {historyFilter === c.key ? 'chip-active' : ''}"
				aria-pressed={historyFilter === c.key}
				onclick={() => setHistory(c.key)}>{c.label}</button
			>
		{/each}
	</div>
{/if}

{#if entries.length === 0}
	<p class="text-sm text-muted">
		{historyFilter === 'everyone' || historyFilter === 'me'
			? 'No logs yet. Add one each time you watch, play, taste or meet it.'
			: 'No logs here yet.'}
	</p>
{:else}
	<ol class="relative space-y-4 border-l-2 border-border pl-5">
		{#each entries as e (e.key)}
			{#if 'play' in e}
				<PlayCard
					play={e.play}
					meId={data.meId}
					ownLogId={data.logs.find((l) => l.playId === e.play.id)?.id ?? null}
					logFields={data.logFields}
					{onopenimage}
				/>
			{:else if !e.mine}
				{@const other = e.log}
				{@const episode = logEpisodeLabel(other.episodes)}
				<li class="relative">
					<span class="absolute top-1.5 -left-[27px] h-3 w-3 rounded-full border-2 border-bg bg-ok"></span>
					<div class="card p-4">
						<div class="flex items-start gap-3">
							<div class="min-w-0 flex-1">
								<p class="font-medium break-words">
									{formatDate(other.date)}{' · '}<span class="text-ok">{e.name}</span>
								</p>
								{#if episode}
									<p class="flex items-center gap-1 text-sm">
										<Icon name="check" size={14} class="shrink-0 text-accent" />
										<span>{episode}</span>
									</p>
								{/if}
								{#if other.external?.lastfm}
									<p class="text-sm text-muted">
										{`${other.external.lastfm.plays.toLocaleString()} ${other.external.lastfm.plays === 1 ? 'track' : 'tracks'}`}
									</p>
								{/if}
								{#if other.location}
									<p class="flex items-center gap-1 text-sm text-muted">
										<Icon name="pin" size={14} />
										{other.location}
									</p>
								{/if}
							</div>
							<Rating value={other.rating} />
						</div>
						{#if other.sealed}
							<p class="mt-2 flex items-center gap-1 text-sm text-muted">
								<Icon name="lock" size={14} class="shrink-0" /> Rating and notes sealed
							</p>
						{/if}
						{#each data.logFields.filter((f) => other.custom[f.key] !== undefined && other.custom[f.key] !== '') as f (f.key)}
							<p class="mt-2 text-sm">
								<span class="text-muted">{f.label}:</span>
								<span class="whitespace-pre-line">{formatFieldValue(f, other.custom[f.key])}</span>
							</p>
						{/each}
						{#if other.notes}<p class="mt-2 text-sm break-words whitespace-pre-line">
								{other.notes}
							</p>{/if}
					</div>
				</li>
			{:else}
				{@const log = e.log}
				{@const li = e.own}
				{@const sl = (log.external as { setlist?: SetlistEvent } | null)?.setlist}
				{@const lfm = (log.external as { lastfm?: { plays: number } } | null)?.lastfm}
				<li class="relative scroll-mt-20" id="log-{log.id}">
					<span class="absolute top-1.5 -left-[27px] h-3 w-3 rounded-full border-2 border-bg bg-accent"
					></span>
					<div class="card p-4">
						<div class="flex items-start gap-3">
							<div class="min-w-0 flex-1">
								<p class="font-medium break-words">
									{formatDate(log.date)}{#if shared}{' · '}<span class="text-accent">You</span>{/if}
								</p>
								{#if log.episodes}
									<p class="flex items-center gap-1 text-sm">
										<Icon name="check" size={14} class="shrink-0 text-accent" />
										<span>{logEpisodeLabel(log.episodes)}</span>
									</p>
								{/if}
								{#if lfm}
									<div class="mt-0.5">
										<LogTracks itemId={item.id} date={log.date} plays={lfm.plays} />
									</div>
								{/if}
								{#if log.location}
									<p class="flex items-center gap-1 text-sm text-muted">
										<Icon name="pin" size={14} />
										{log.location}
									</p>
								{/if}
							</div>
							<Rating value={log.rating} />
							<a href="/logs/{log.id}/edit" class="btn btn-ghost btn-sm px-2" aria-label="Edit log"
								><Icon name="edit" size={14} /></a
							>
						</div>
						{#each data.logFields.filter((f) => log.custom[f.key] !== undefined && log.custom[f.key] !== '') as f (f.key)}
							<p class="mt-2 text-sm">
								<span class="text-muted">{f.label}:</span>
								<span class="whitespace-pre-line">{formatFieldValue(f, log.custom[f.key])}</span>
							</p>
						{/each}
						{#if log.notes}<p class="mt-2 text-sm whitespace-pre-line">{log.notes}</p>{/if}
						{#if log.price !== null}<p class="mt-1 text-xs text-muted">Price paid: {log.price}</p>{/if}
						{#if sl}
							<!-- The newest show's setlist is open; older ones expand on tap -->
							<details class="mt-3 rounded-lg bg-surface-2 p-3 text-sm" open={li === 0}>
								<summary class="cursor-pointer font-medium">
									<Icon name="music" size={14} class="inline" />
									{sl.songs.length ? `Setlist · ${sl.songs.length} songs` : 'Setlist'}{sl.tour
										? ` · ${sl.tour}`
										: ''}
								</summary>
								{#each setlistSections(sl.songs) as sec, si (si)}
									{#if sec.label}
										<p class="mt-3 text-xs font-semibold tracking-wide text-muted uppercase">
											{sec.label}
										</p>
									{/if}
									<ol class="mt-2 list-decimal space-y-0.5 pl-6" start={sec.songs[0].n}>
										{#each sec.songs as s (s.n)}
											<li>
												{s.name}{#if s.cover}<span class="text-muted">
														({s.cover} cover)</span
													>{/if}{#if s.info}<span class="text-xs text-muted"> · {s.info}</span>{/if}
											</li>
										{/each}
									</ol>
								{/each}
								{#if !sl.songs.length}
									<p class="mt-2 text-muted">
										setlist.fm has this show but no songs yet. Fans usually add them within a few days.
									</p>
								{/if}
								<div class="mt-3 flex flex-wrap items-center gap-3">
									{#if sl.url}<a class="text-accent" href={sl.url} target="_blank" rel="noopener noreferrer"
											>View on setlist.fm</a
										>{/if}
									{#if data.canSetlist}
										<form method="POST" action="?/refreshSetlist" use:enhance>
											<input type="hidden" name="logId" value={log.id} />
											<button class="text-accent hover:underline">Check for updates</button>
										</form>
									{/if}
								</div>
							</details>
						{:else if data.canSetlist}
							<a href="/logs/{log.id}/edit" class="btn btn-sm mt-3">
								<Icon name="music" size={14} /> Find the setlist
							</a>
						{/if}
						{#if data.canSetlist && (sl || log.location)}
							<div class="mt-3"><SameNight logId={log.id} /></div>
						{/if}
						{#if log.images.length}
							<div class="mt-3 flex flex-wrap gap-2">
								{#each log.images as img (img.id)}
									<button
										type="button"
										class="h-20 w-20 overflow-hidden rounded-lg bg-surface-2"
										onclick={() => onopenimage(imageSrc(img, 'full'))}
									>
										<img src={imageSrc(img)} alt="" loading="lazy" class="h-full w-full object-cover" />
									</button>
								{/each}
							</div>
						{/if}
					</div>
				</li>
			{/if}
		{/each}
	</ol>
	{#each hints as h (h)}<p class="hint">{h}</p>{/each}
{/if}
