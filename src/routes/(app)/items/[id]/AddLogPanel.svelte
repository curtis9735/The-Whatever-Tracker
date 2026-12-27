<script lang="ts">
	import { enhance } from '$app/forms';
	import { entryFromForm, newEntryId, unsavedNote, unsavedParts } from '$lib/offline/helpers';
	import { queueLog } from '$lib/offline/runtime.svelte';
	import { showPlace } from '$lib/setlists';
	import type { SetlistEvent } from '$lib/types';
	import EpisodeSelect from '$lib/components/EpisodeSelect.svelte';
	import ImagePicker from '$lib/components/ImagePicker.svelte';
	import LogFields from '$lib/components/LogFields.svelte';
	import SetlistPicker from '$lib/components/SetlistPicker.svelte';
	import type { ActionData, PageData } from './$types';

	let {
		data,
		form,
		trackerSeasons,
		open = $bindable(),
		formKey = $bindable(),
		season = $bindable(),
		episode = $bindable(),
		onsaved
	}: {
		data: PageData;
		form: ActionData;
		trackerSeasons: { number: number; aired: number; episodeCount: number }[];
		open: boolean;
		formKey: number;
		season: number | null;
		episode: number | null;
		/** The log was saved on the server */
		onsaved: () => void;
	} = $props();

	const item = $derived(data.item);
	const cat = $derived(data.category);

	let busy = $state(false);

	// No connection (or the request couldn't get through): the log waits on the phone and is sent later
	let savedOffline = $state<string | null>(null);
	async function saveOffline(form: FormData, id: string) {
		try {
			await queueLog({
				id,
				userId: data.user.id,
				createdAt: Date.now(),
				itemId: item.id,
				label: item.title,
				listName: cat.name,
				...entryFromForm(form, data.today)
			});
		} catch {
			savedOffline = null;
			return false;
		}
		savedOffline = `Saved on this phone. It'll be sent when you're back online.${unsavedNote(unsavedParts(form))}`;
		return true;
	}
	function resetLogForm() {
		open = false;
		setlist = null;
		logDate = undefined;
		logLocation = undefined;
		formKey++;
	}

	// Concert logs: picking a setlist fills date + venue
	let logDate = $state<string | undefined>(undefined);
	let logLocation = $state<string | undefined>(undefined);
	let setlist = $state<SetlistEvent | null>(null);

	function onSetlist(e: SetlistEvent | null) {
		if (e) {
			logDate = e.date;
			logLocation = showPlace(e);
		}
	}
</script>

{#if open}
	{#key formKey}
		<form
			id="add-log"
			method="POST"
			action="?/addLog"
			enctype="multipart/form-data"
			class="scroll-mt-20 space-y-4 rounded-[18px] bg-surface p-4 not-last:mb-3"
			use:enhance={({ cancel, formData }) => {
				savedOffline = null;
				const entryId = newEntryId();
				if (!navigator.onLine) {
					cancel();
					void saveOffline(formData, entryId).then((ok) => ok && resetLogForm());
					return;
				}
				// If the reply is lost on the way back, the log may be saved already: the same id lets the
				// server see that when the copy kept on the phone is sent
				formData.set('offline_id', entryId);
				busy = true;
				return async ({ result, update }) => {
					// A TypeError is the browser failing to reach the server at all
					if (result.type === 'error' && result.error instanceof TypeError) {
						busy = false;
						if (await saveOffline(formData, entryId)) resetLogForm();
						return;
					}
					await update();
					busy = false;
					if (result.type === 'success') {
						resetLogForm();
						onsaved();
					}
				};
			}}
		>
			{#if form?.logError}<p class="error-box" role="alert">{form.logError}</p>{/if}
			{#if data.tracked}
				<EpisodeSelect
					seasons={trackerSeasons}
					episodesUrl={(s) => `/items/${item.id}/episodes?season=${s}`}
					bind:season
					bind:episode
					noneLabel="No particular episode"
					id="log-episode"
				/>
			{/if}
			{#if data.canSetlist}
				<SetlistPicker itemId={item.id} bind:selected={setlist} onpick={onSetlist} />
				<input type="hidden" name="log_external" value={setlist ? JSON.stringify({ setlist }) : ''} />
			{/if}
			<LogFields
				logFields={data.logFields}
				dateDefault={data.today}
				bind:date={logDate}
				bind:location={logLocation}
				locationLabel={data.canSetlist ? 'Venue' : 'Where'}
			/>
			<ImagePicker prefix="logimg_" label="Photos" />
			<div class="flex flex-col gap-2 sm:flex-row">
				<button class="btn btn-primary w-full sm:w-auto" disabled={busy}
					>{busy ? 'Saving…' : 'Save log'}</button
				>
				<button type="button" class="btn" onclick={() => (open = false)}>Cancel</button>
			</div>
		</form>
	{/key}
{/if}
{#if form?.warning}<p class="error-box not-last:mb-3" role="alert">{form.warning}</p>{/if}
{#if savedOffline}<p class="ok-box not-last:mb-3" role="status">{savedOffline}</p>{/if}
