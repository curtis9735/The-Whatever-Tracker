<script lang="ts">
	import { enhance, applyAction } from '$app/forms';
	import { goto } from '$app/navigation';
	import { headline, decideWinners, unscored } from '$lib/plays';
	import { toInput, type Pad } from './pad';

	// Date and place, "Who won?" for a game without scores, and saving
	let {
		pad,
		meId,
		playId,
		itemId,
		onsaved
	}: { pad: Pad; meId: number; playId: number | null; itemId: number; onsaved: () => void } = $props();

	const input = $derived(toInput(pad));
	const scores = $derived(pad.mode === 'teams' ? pad.teamScores : pad.players.map((p) => p.score));
	const askWho = $derived(
		pad.mode !== 'coop' && (pad.mode === 'teams' || pad.players.length > 1) && unscored(scores)
	);
	const choices = $derived(
		pad.mode === 'teams'
			? pad.teamScores.map((_, t) => ({ id: t, name: `Team ${t + 1}` }))
			: pad.players.map((p) => ({ id: p.key, name: p.userId === meId ? 'You' : p.name }))
	);
	const chosen = $derived(pad.mode === 'teams' ? pad.wonTeams : pad.wonKeys);
	function choose(id: number) {
		const next = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id];
		if (pad.mode === 'teams') pad.wonTeams = next;
		else pad.wonKeys = next;
	}

	const result = $derived(
		decideWinners({
			...input,
			players: input.players.map((p) => ({ score: p.score, team: p.team }))
		})
	);
	const summary = $derived(
		'won' in result
			? headline(
					{
						...input,
						id: 0,
						players: input.players.map((p, i) => ({
							...p,
							name: p.name ?? '',
							guest: false,
							won: result.won[i]
						}))
					},
					meId
				)
			: null
	);

	let busy = $state(false);
	let message = $state('');
	const failed = "Couldn't save. The game is kept on this phone: try again when you're back online.";
</script>

<form
	method="POST"
	action="?/save"
	class="space-y-4"
	use:enhance={({ cancel }) => {
		message = '';
		if (!navigator.onLine) {
			message = failed;
			cancel();
			return;
		}
		busy = true;
		return async ({ result }) => {
			if (result.type === 'success') {
				onsaved();
				await goto(`/items/${itemId}`, { invalidateAll: true, replaceState: true });
				return;
			}
			busy = false;
			if (result.type === 'failure') message = String(result.data?.message ?? failed);
			else if (result.type === 'error') message = failed;
			// Signed out: the game stays on the phone
			else await applyAction(result);
		};
	}}
>
	<input type="hidden" name="play" value={JSON.stringify(input)} />
	{#if playId}<input type="hidden" name="playId" value={playId} />{/if}

	{#if askWho}
		<fieldset>
			<legend class="label">Who won?</legend>
			<div class="flex flex-wrap gap-2">
				{#each choices as c (c.id)}
					<button
						type="button"
						class="chip min-h-11 max-w-full md:min-h-11 {chosen.includes(c.id) ? 'chip-active' : ''}"
						aria-pressed={chosen.includes(c.id)}
						onclick={() => choose(c.id)}><span class="truncate">{c.name}</span></button
					>
				{/each}
			</div>
		</fieldset>
	{/if}
	{#if summary}<p class="text-center text-lg font-semibold break-words" role="status">{summary}</p>{/if}

	<label class="block">
		<span class="label">Date</span>
		<input type="date" class="input" bind:value={pad.date} required />
	</label>
	<label class="block">
		<span class="label">Place (optional)</span>
		<input class="input" bind:value={pad.place} maxlength="200" />
	</label>

	{#if message}<p class="error-box" role="alert">{message}</p>{/if}
	<button class="btn btn-primary w-full" disabled={busy || !summary || !pad.date}>
		{busy ? 'Saving…' : 'Save game'}
	</button>
	<button type="button" class="btn w-full" disabled={busy} onclick={() => (pad.step = 'score')}>Back</button>
</form>
