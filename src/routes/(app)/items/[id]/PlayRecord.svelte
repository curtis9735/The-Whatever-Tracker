<script lang="ts">
	import Stamp from '$lib/components/Stamp.svelte';
	import { householdRecord, type PlayResult } from '$lib/plays';

	let { plays, meId }: { plays: PlayResult[]; meId: number } = $props();

	const record = $derived(householdRecord(plays, meId));
	const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
</script>

{#if record}
	<div class="rounded-[18px] bg-surface p-4 text-sm break-words">
		<h2 class="mb-2 font-display text-lg font-bold">Household record</h2>
		{#if record.members.length}
			<ul class="space-y-1">
				{#each record.members as m (m.userId)}
					<li class="flex items-baseline justify-between gap-3">
						<span class="min-w-0 truncate font-medium">{m.name}</span>
						<span class="shrink-0 text-muted">{count(m.wins, 'win')} · {count(m.plays, 'play')}</span>
					</li>
				{/each}
			</ul>
		{/if}
		{#if record.best}
			<p class="mt-2">
				<span class="text-muted">Best score{record.best.lowWins ? ' (lowest)' : ''}:</span>
				{record.best.score} · {record.best.who}
			</p>
		{/if}
		{#if record.last}
			<p class="mt-1">
				<span class="text-muted">Last game:</span>
				{record.last.label} · <Stamp date={record.last.date} />
			</p>
		{/if}
		{#if record.coop}
			<p class="mt-2 font-medium">Beat the game {record.coop.beaten} of {record.coop.played}</p>
			<p class="text-muted">
				Last co-op: {record.coop.lastWon ? 'won' : 'lost'} · <Stamp date={record.coop.lastDate} />
			</p>
		{/if}
	</div>
{/if}
