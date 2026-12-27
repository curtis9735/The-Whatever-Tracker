<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import BackLink from '$lib/components/BackLink.svelte';
	import type { PlayMode } from '$lib/plays';
	import { loadPad, scoringStep, startPad, storePad, type Pad } from './pad';
	import FinishStep from './FinishStep.svelte';
	import PlayerPicker from './PlayerPicker.svelte';
	import Scoreboard from './Scoreboard.svelte';
	import TeamsStep from './TeamsStep.svelte';

	let { data, form } = $props();

	// The pad keeps its own copy of the game from here on
	const initial = untrack(() => startPad(data));
	// (the client id is new every time, so it doesn't count as a change)
	const asChanged = (p: Pad) => JSON.stringify({ ...p, clientId: '' });
	const untouched = asChanged(initial);
	let pad = $state<Pad>(initial);
	// A new game is kept on the phone, so it survives closing the app; changes to a saved game aren't
	const key = untrack(() => (data.edit ? null : `wt-play:${data.meId}:${data.itemId}`));
	let ready = $state(false);
	let kept = $state(false);
	let saved = false;

	$effect(() => {
		untrack(() => {
			const old = key ? loadPad(key, data) : null;
			if (old) pad = old;
			ready = true;
		});
	});
	$effect(() => {
		const json = JSON.stringify(pad);
		const changed = asChanged(pad) !== untouched;
		if (!ready || !key || saved) return;
		kept = changed;
		storePad(key, changed ? json : null);
	});

	function onsaved() {
		saved = true;
		if (key) storePad(key, null);
	}
	function startOver() {
		if (!confirm('Start over? The scores so far are cleared.')) return;
		pad = untrack(() => startPad(data));
	}
	function setMode(mode: PlayMode) {
		if (pad.mode === mode) return;
		pad.mode = mode;
		// Teams are picked (or checked) before scoring
		pad.step = mode === 'teams' ? 'teams' : scoringStep(pad);
	}

	const modes: [PlayMode, string][] = [
		['own', 'Each for own'],
		['teams', 'Teams'],
		['coop', 'Co-op']
	];
	/** The mode and players are chosen before scoring; team scores have a screen to themselves */
	const setup = $derived(pad.step === 'teams' || (pad.step === 'score' && pad.mode !== 'teams'));
</script>

<svelte:head><title>Score pad · {data.title}</title></svelte:head>

<!-- The pad's own parts are styled from here: big scores, and buttons that show on the grey rows -->
<div
	class="mx-auto max-w-md space-y-4 [&_[aria-label$='a_score']]:font-display [&_[aria-label$='a_score']]:text-4xl [&_[aria-label$='a_score']]:font-extrabold [&_.card.ring-2]:ring-accent [&_button]:touch-manipulation"
>
	<div>
		<BackLink href="/items/{data.itemId}" class="min-h-11">Back to the game</BackLink>
		<h1 class="font-display text-2xl font-extrabold break-words">{data.title}</h1>
		{#if data.suggested && !data.edit}
			<p class="text-sm text-muted">
				BoardGameGeek says: {data.suggested === 'coop' ? 'co-op game' : 'team game'}
			</p>
		{/if}
	</div>

	{#if setup}
		<fieldset>
			<legend class="label">How are you playing?</legend>
			<div class="grid grid-cols-3 gap-1 rounded-2xl bg-surface p-1">
				{#each modes as [mode, label] (mode)}
					<button
						type="button"
						class="min-h-11 rounded-xl px-1 text-sm font-semibold {pad.mode === mode
							? 'bg-accent text-accent-fg'
							: 'text-muted'}"
						aria-pressed={pad.mode === mode}
						onclick={() => setMode(mode)}>{label}</button
					>
				{/each}
			</div>
		</fieldset>
		<PlayerPicker {pad} members={data.members} guests={data.guests} meId={data.meId} />
	{/if}

	{#if pad.step === 'teams'}
		<TeamsStep {pad} meId={data.meId} />
	{:else if pad.step === 'score'}
		<Scoreboard {pad} meId={data.meId} />
	{:else}
		<FinishStep {pad} meId={data.meId} itemId={data.itemId} playId={data.edit?.id ?? null} {onsaved} />
	{/if}

	{#if kept}
		<button type="button" class="btn btn-ghost w-full text-muted" onclick={startOver}>Start over</button>
	{/if}

	{#if data.edit}
		{#if form?.message}<p class="error-box" role="alert">{form.message}</p>{/if}
		<form
			method="POST"
			action="?/delete"
			use:enhance={({ cancel }) => {
				if (
					!confirm(
						'Delete this game? The logs it made are deleted too, except where someone added their own rating, notes or photos.'
					)
				)
					cancel();
			}}
		>
			<input type="hidden" name="playId" value={data.edit.id} />
			<button class="btn btn-ghost w-full text-danger">Delete game</button>
		</form>
	{/if}
</div>
