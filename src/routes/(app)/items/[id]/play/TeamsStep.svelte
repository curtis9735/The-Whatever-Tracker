<script lang="ts">
	import { MAX_PLAYERS, shuffleTeams } from '$lib/plays';
	import Icon from '$lib/components/Icon.svelte';
	import { teamsIssue, type Pad } from './pad';

	// Picking teams: tap a name to put it on the highlighted team, tap it there to take it off
	let { pad, meId }: { pad: Pad; meId: number } = $props();

	let picked = $state(0);
	const count = $derived(pad.teamScores.length);
	const active = $derived(Math.min(picked, count - 1));
	const unplaced = $derived(pad.players.filter((p) => p.team === null));
	const hint = $derived(
		pad.players.length < 2
			? 'Choose at least 2 players'
			: unplaced.length
				? `Tap who's on team ${active + 1}`
				: 'Everyone has a team'
	);

	const called = (p: Pad['players'][number]) => (p.userId === meId ? 'You' : p.name);

	function addTeam() {
		pad.teamScores.push(0);
		picked = count - 1;
	}
	function removeTeam(t: number) {
		for (const p of pad.players) {
			if (p.team === null) continue;
			if (p.team === t) p.team = null;
			else if (p.team > t) p.team--;
		}
		pad.teamScores.splice(t, 1);
		pad.wonTeams = [];
		picked = 0;
	}
	function shuffle() {
		const teams = shuffleTeams(pad.players.length, count);
		pad.players.forEach((p, i) => (p.team = teams[i]));
	}
	const chip = 'chip min-h-11 max-w-full md:min-h-11';
</script>

<div class="space-y-3">
	<p class="text-sm font-medium" role="status">{hint}</p>
	{#if unplaced.length}
		<div class="flex flex-wrap gap-2">
			{#each unplaced as p (p.key)}
				<button type="button" class={chip} onclick={() => (p.team = active)}
					><span class="truncate">{called(p)}</span></button
				>
			{/each}
		</div>
	{/if}

	{#each pad.teamScores as _, t (t)}
		<div class="card p-3 {t === active ? '!border-accent ring-2 ring-accent/30' : ''}">
			<div class="flex items-center gap-2">
				<button
					type="button"
					class="min-h-11 min-w-0 flex-1 text-left font-semibold"
					aria-pressed={t === active}
					onclick={() => (picked = t)}>Team {t + 1}</button
				>
				{#if count > 2}
					<button
						type="button"
						class="btn btn-ghost h-11 w-11 px-0"
						aria-label="Remove team {t + 1}"
						onclick={() => removeTeam(t)}><Icon name="x" size={16} /></button
					>
				{/if}
			</div>
			<div class="flex flex-wrap gap-2">
				{#each pad.players.filter((p) => p.team === t) as p (p.key)}
					<button
						type="button"
						class="{chip} chip-active"
						aria-label="Take {called(p)} off team {t + 1}"
						onclick={() => {
							p.team = null;
							picked = t;
						}}><span class="truncate">{called(p)}</span></button
					>
				{:else}
					<!-- The rest of an empty card picks it too -->
					<button
						type="button"
						class="min-h-11 flex-1 text-left text-sm text-muted"
						tabindex="-1"
						onclick={() => (picked = t)}>Nobody yet</button
					>
				{/each}
			</div>
		</div>
	{/each}

	<div class="flex flex-wrap gap-2">
		<button
			type="button"
			class="btn flex-1"
			disabled={count >= Math.min(pad.players.length, MAX_PLAYERS)}
			onclick={addTeam}>Add a team</button
		>
		<button type="button" class="btn flex-1" disabled={pad.players.length < 2} onclick={shuffle}
			>Shuffle</button
		>
	</div>
	<button
		type="button"
		class="btn btn-primary w-full"
		disabled={!!teamsIssue(pad)}
		onclick={() => (pad.step = 'score')}>Start scoring</button
	>
</div>
