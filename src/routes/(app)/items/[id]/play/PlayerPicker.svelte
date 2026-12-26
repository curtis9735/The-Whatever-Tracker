<script lang="ts">
	import { MAX_GUEST_NAME, MAX_PLAYERS } from '$lib/plays';
	import { nextKey, type Pad } from './pad';

	// Who's playing: household members, guests from earlier games, and new guests
	let {
		pad,
		members,
		guests,
		meId
	}: {
		pad: Pad;
		members: { userId: number; name: string }[];
		guests: string[];
		meId: number;
	} = $props();

	const full = $derived(pad.players.length >= MAX_PLAYERS);
	const same = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();
	// Players without a member chip: guests, and (in a saved game) people who no longer have the list
	const playing = $derived(pad.players.filter((p) => !members.some((m) => m.userId === p.userId)));
	const quick = $derived(
		guests.filter((g) => !playing.some((p) => same(p.name, g)) && !members.some((m) => same(m.name, g)))
	);

	let adding = $state(false);
	let name = $state('');
	let problem = $state('');

	function add(userId: number | null, who: string) {
		if (full) return;
		pad.players.push({ key: nextKey(pad), userId, name: who, score: 0, team: null });
	}
	function remove(key: number) {
		pad.players = pad.players.filter((p) => p.key !== key);
		pad.wonKeys = pad.wonKeys.filter((k) => k !== key);
	}
	function toggle(m: { userId: number; name: string }) {
		const at = pad.players.find((p) => p.userId === m.userId);
		if (at) remove(at.key);
		else add(m.userId, m.name);
	}
	function addGuest() {
		const who = name.trim().slice(0, MAX_GUEST_NAME);
		if (!who) return;
		if (playing.some((p) => same(p.name, who))) problem = `${who} is already playing.`;
		else if (members.some((m) => same(m.name, who))) problem = `${who} is already in the list above.`;
		else {
			add(null, who);
			name = '';
			problem = '';
			adding = false;
		}
	}
	const chip = 'chip min-h-11 max-w-full md:min-h-11';
</script>

<fieldset>
	<legend class="label">Who's playing?</legend>
	<div class="flex flex-wrap gap-2">
		{#each members as m (m.userId)}
			{@const on = pad.players.some((p) => p.userId === m.userId)}
			<button
				type="button"
				class="{chip} {on ? 'chip-active' : ''}"
				aria-pressed={on}
				disabled={!on && full}
				onclick={() => toggle(m)}><span class="truncate">{m.userId === meId ? 'You' : m.name}</span></button
			>
		{/each}
		{#each playing as p (p.key)}
			<button type="button" class="{chip} chip-active" aria-pressed="true" onclick={() => remove(p.key)}
				><span class="truncate">{p.name}</span></button
			>
		{/each}
		{#each quick as g (g)}
			<button type="button" class={chip} aria-pressed="false" disabled={full} onclick={() => add(null, g)}
				><span class="truncate">{g}</span></button
			>
		{/each}
		{#if !adding}
			<button type="button" class="{chip} border-dashed" disabled={full} onclick={() => (adding = true)}
				>+ Add a guest</button
			>
		{/if}
	</div>
	{#if adding}
		<div class="mt-2 flex gap-2">
			<!-- svelte-ignore a11y_autofocus -->
			<input
				class="input min-w-0 flex-1"
				bind:value={name}
				maxlength={MAX_GUEST_NAME}
				placeholder="Guest's name"
				aria-label="Guest's name"
				autofocus
				onkeydown={(e) => {
					if (e.key !== 'Enter') return;
					e.preventDefault();
					addGuest();
				}}
			/>
			<button type="button" class="btn shrink-0" onclick={addGuest}>Add</button>
			<button
				type="button"
				class="btn btn-ghost shrink-0 px-2"
				onclick={() => {
					adding = false;
					problem = '';
				}}>Cancel</button
			>
		</div>
		{#if problem}<p class="mt-1 text-sm text-danger" role="alert">{problem}</p>{/if}
	{/if}
</fieldset>
