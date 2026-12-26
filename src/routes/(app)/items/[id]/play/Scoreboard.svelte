<script lang="ts">
	import { aheadLabel } from '$lib/plays';
	import { teamsIssue, type Pad } from './pad';
	import ScoreControl from './ScoreControl.svelte';

	// The running scores (players or teams), or did you beat the game
	let { pad, meId }: { pad: Pad; meId: number } = $props();

	const called = (p: Pad['players'][number]) => (p.userId === meId ? 'You' : p.name);
	const ahead = $derived(
		pad.mode === 'teams'
			? aheadLabel(
					pad.teamScores.map((_, t) => `Team ${t + 1}`),
					pad.teamScores,
					pad.lowWins
				)
			: aheadLabel(
					pad.players.map(called),
					pad.players.map((p) => p.score),
					pad.lowWins
				)
	);
	const ready = $derived(
		pad.mode === 'coop'
			? pad.players.length > 0 && pad.coopWon !== null
			: pad.mode === 'teams'
				? !teamsIssue(pad)
				: pad.players.length > 0
	);
</script>

<div class="space-y-3">
	{#if pad.mode === 'coop'}
		<fieldset>
			<legend class="label">Did you beat the game?</legend>
			<div class="grid grid-cols-2 gap-2">
				{#each [true, false] as won (won)}
					<button
						type="button"
						class="btn min-h-14 {pad.coopWon === won ? 'chip-active' : ''}"
						aria-pressed={pad.coopWon === won}
						onclick={() => (pad.coopWon = won)}>{won ? 'We won' : 'We lost'}</button
					>
				{/each}
			</div>
		</fieldset>
	{:else}
		<ul class="space-y-2">
			{#if pad.mode === 'teams'}
				{#each pad.teamScores as _, t (t)}
					<li class="card flex items-center gap-2 p-3">
						<div class="min-w-0 flex-1 break-words">
							<p class="font-semibold">Team {t + 1}</p>
							<p class="text-xs text-muted">
								{pad.players
									.filter((p) => p.team === t)
									.map(called)
									.join(', ')}
							</p>
						</div>
						<ScoreControl bind:value={pad.teamScores[t]} label="Team {t + 1}" />
					</li>
				{/each}
			{:else}
				{#each pad.players as p (p.key)}
					<li class="card flex items-center gap-2 p-3">
						<span class="min-w-0 flex-1 truncate font-semibold">{called(p)}</span>
						<ScoreControl bind:value={p.score} label={called(p)} />
					</li>
				{/each}
			{/if}
		</ul>
		<label class="flex min-h-11 items-center gap-3 text-sm">
			<input type="checkbox" class="h-5 w-5 accent-accent" bind:checked={pad.lowWins} />
			Lowest score wins
		</label>
		{#if ahead}<p class="text-center font-medium break-words" role="status">{ahead}</p>{/if}
	{/if}

	{#if !pad.players.length}
		<p class="text-sm text-muted">Choose who's playing.</p>
	{:else if pad.mode === 'coop' && pad.coopWon === null}
		<p class="text-sm text-muted">Say whether you won or lost to finish.</p>
	{/if}
	<button type="button" class="btn btn-primary w-full" disabled={!ready} onclick={() => (pad.step = 'finish')}
		>Finish and save</button
	>
	{#if pad.mode === 'teams'}
		<button type="button" class="btn w-full" onclick={() => (pad.step = 'teams')}>Change teams</button>
	{/if}
</div>
