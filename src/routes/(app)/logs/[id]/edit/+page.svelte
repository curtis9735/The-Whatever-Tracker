<script lang="ts">
	import BackLink from '$lib/components/BackLink.svelte';
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { imageSrc } from '$lib/images';
	import { showPlace } from '$lib/setlists';
	import type { SetlistEvent } from '$lib/types';
	import Icon from '$lib/components/Icon.svelte';
	import ImagePicker from '$lib/components/ImagePicker.svelte';
	import LogFields from '$lib/components/LogFields.svelte';
	import SetlistPicker from '$lib/components/SetlistPicker.svelte';
	import { categoryVars } from '$lib/kinds';
	import EpisodeSelect from '$lib/components/EpisodeSelect.svelte';
	import { logEpisodeLabel } from '$lib/episodes';
	import { unsavedChanges } from '$lib/unsaved.svelte';

	let { data, form } = $props();
	const existing = $derived((data.log.external as { setlist?: SetlistEvent } | null)?.setlist ?? null);

	// Form fields start from the log being edited, then belong to the user
	let chosen = $state<SetlistEvent | null>(untrack(() => existing));
	let logDate = $state<string>(untrack(() => data.log.date));
	let logLocation = $state<string>(untrack(() => data.log.location ?? ''));
	let keepSetlist = $state(true);
	let busy = $state(false);
	let formEl = $state<HTMLFormElement>();
	const unsaved = unsavedChanges(() => formEl);

	// Shows linked to TMDB: which episode this log is for
	let epSeason = $state<number | null>(
		untrack(() => (data.plays.length === 1 ? data.plays[0].season : null))
	);
	let epNumber = $state<number | null>(
		untrack(() => (data.plays.length === 1 ? data.plays[0].episode : null))
	);
	let seasons = $state<{ number: number; aired: number; episodeCount: number }[]>([]);
	$effect(() => {
		const p = data.seasons;
		if (!p) return;
		let live = true;
		p.then((s) => {
			if (live) seasons = s;
		});
		return () => {
			live = false;
		};
	});
	const playsLabel = $derived(
		data.plays.length > 1
			? logEpisodeLabel({
					count: data.plays.length,
					first: data.plays[0],
					last: data.plays[data.plays.length - 1],
					title: null
				})
			: null
	);

	function onSetlist(e: SetlistEvent | null) {
		if (e) {
			logDate = e.date;
			logLocation = showPlace(e);
		}
	}
</script>

<svelte:head><title>Edit log · {data.item.title} · The Whatever Tracker</title></svelte:head>

<div class="mx-auto max-w-2xl" style={categoryVars(data.category.color)}>
	<BackLink href="/items/{data.item.id}" class="mb-4">{data.item.title}</BackLink>
	<h1 class="mb-5 font-display text-3xl font-extrabold">Edit log</h1>

	<form
		method="POST"
		action="?/save"
		enctype="multipart/form-data"
		class="space-y-5 rounded-[18px] bg-surface p-4 sm:p-5"
		bind:this={formEl}
		use:enhance={() => {
			busy = true;
			unsaved.markSaving();
			return async ({ update }) => {
				await update({ reset: false });
				busy = false;
				unsaved.doneSaving();
			};
		}}
	>
		{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}

		{#if data.canSetlist}
			{#if data.pick && !existing}
				<p class="rounded-[14px] bg-bg p-3 text-sm">
					Saved. setlist.fm lists more than one {data.item.title} show that day, so pick yours below to add its
					venue and setlist.
				</p>
			{/if}
			<!-- Attach, change or remove the setlist.fm show for this log -->
			<SetlistPicker
				itemId={data.item.id}
				initialDate={existing ? null : data.log.date}
				autoPick={data.pick || (!logLocation.trim() && logDate === data.log.date)}
				bind:selected={chosen}
				onpick={onSetlist}
			/>
			<input type="hidden" name="log_external" value={chosen ? JSON.stringify({ setlist: chosen }) : ''} />
		{:else if existing}
			<div class="rounded-[14px] bg-bg p-4 text-sm">
				<p class="font-medium">
					Setlist: {existing.venue}, {existing.city} ({existing.songs.length} songs)
				</p>
				<label class="mt-2 flex items-center gap-2">
					<input type="checkbox" bind:checked={keepSetlist} class="h-4 w-4 accent-[var(--accent)]" /> Keep setlist
				</label>
				<input
					type="hidden"
					name="log_external"
					value={keepSetlist ? JSON.stringify(data.log.external) : ''}
				/>
			</div>
		{/if}

		{#if data.tracked}
			{#if playsLabel}
				<p class="rounded-[14px] bg-bg p-4 text-sm">
					<span class="font-medium">{playsLabel}</span>
					<span class="text-muted">· marked together. Deleting this log un-watches them.</span>
				</p>
			{:else}
				<input type="hidden" name="log_episode_set" value="1" />
				<EpisodeSelect
					{seasons}
					episodesUrl={(s) => `/items/${data.item.id}/episodes?season=${s}`}
					bind:season={epSeason}
					bind:episode={epNumber}
					noneLabel="No particular episode"
					id="log-episode"
				/>
			{/if}
		{/if}

		<LogFields
			logFields={data.logFields}
			values={data.log}
			dateDefault={data.today}
			bind:date={logDate}
			bind:location={logLocation}
			locationLabel={data.canSetlist ? 'Venue' : 'Where'}
		/>

		<ImagePicker prefix="logimg_" label="Add photos" />

		<div class="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
			<button class="btn btn-primary w-full sm:w-auto" disabled={busy}
				>{busy ? 'Saving…' : 'Save changes'}</button
			>
			<a class="btn" href="/items/{data.item.id}">Cancel</a>
			{#if unsaved.dirty}<p class="text-sm text-muted">You have unsaved changes.</p>{/if}
		</div>
	</form>

	{#if data.images.length}
		<h2 class="mt-8 mb-2 font-display text-lg font-bold">Photos on this log</h2>
		<div class="grid grid-cols-3 gap-2 sm:grid-cols-4">
			{#each data.images as img (img.id)}
				<div>
					<img src={imageSrc(img)} alt="" class="aspect-square w-full rounded-[10px] object-cover" />
					<form
						method="POST"
						action="?/deleteImage"
						use:enhance={({ cancel }) => {
							if (!confirm('Delete this photo?')) cancel();
						}}
					>
						<input type="hidden" name="imageId" value={img.id} />
						<button class="btn btn-ghost btn-sm mt-1 text-danger"
							><Icon name="trash" size={14} /> Delete</button
						>
					</form>
				</div>
			{/each}
		</div>
	{/if}

	<form
		method="POST"
		action="?/delete"
		class="mt-10 border-t border-border pt-6"
		use:enhance={({ cancel }) => {
			const unwatch = data.plays.length
				? ` ${data.plays.length === 1 ? 'Its episode' : 'Its episodes'} will be marked unwatched.`
				: '';
			if (!confirm(`Delete this log and its photos?${unwatch}`)) return cancel();
			// Leaving after the delete is expected: no second question about unsaved edits
			unsaved.markSaving();
			return async ({ update }) => {
				await update();
				unsaved.doneSaving();
			};
		}}
	>
		<button class="btn btn-ghost btn-sm text-danger"><Icon name="trash" size={14} /> Delete log</button>
	</form>
</div>
